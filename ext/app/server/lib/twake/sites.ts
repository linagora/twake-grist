import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { expressWrap } from "app/server/lib/expressWrap";
import log from "app/server/lib/log";
import { siteDomainsOf } from "app/server/lib/twake/siteNames";
import { asOfParam, currentEmails, inTransaction, lockEmailChanges } from "app/server/lib/twake/store";

import * as express from "express";

/**
 * One team site of Grist per organization of the Workplace, known by the id of the organization, never by its name.
 * Its members are the people of the organization, as `members` of the site: Grist suggests them in its share dialog,
 * and gives them no document. The account of the installation (GRIST_DEFAULT_EMAIL) makes the site and is its only
 * owner; an admin of the organization is a member like the others.
 */

export interface Site {
  organization_id: string;
  org_id: number;
  domain: string;
  deleted: boolean;
}

/** The account of the installation, which acts on the sites */
export async function installationAccount(db: HomeDBManager) {
  const email = process.env.GRIST_DEFAULT_EMAIL;
  if (!email) { throw new ApiError("GRIST_DEFAULT_EMAIL is not set: no account makes the sites", 503); }
  return db.getUserByLogin(email);
}

export async function siteOf(db: HomeDBManager, organizationId: string): Promise<Site | null> {
  // An account option may hold one, which a text of Postgres cannot: no site has it
  if (organizationId.includes("\u0000")) { return null; }
  const rows: { org_id: number, domain: string, deleted_at: Date | null }[] = await db.connection.query(
    `SELECT s.org_id, o.domain, s.deleted_at FROM twake_sites s JOIN orgs o ON o.id = s.org_id
      WHERE s.organization_id = $1`, [organizationId]);
  const row = rows[0];
  return row ? { organization_id: organizationId, org_id: row.org_id, domain: row.domain, deleted: Boolean(row.deleted_at) } : null;
}

/** The organization of the Workplace a team site stands for; null for a personal site or a site made in Grist */
export async function organizationOfOrg(db: HomeDBManager, orgId: number): Promise<string | null> {
  const rows: { organization_id: string }[] = await db.connection.query(
    `SELECT organization_id FROM twake_sites WHERE org_id = $1`, [orgId]);
  return rows[0]?.organization_id ?? null;
}

/** Makes the site of an organization, or renames it; a deleted organization that comes back gets its site back */
export async function ensureSite(db: HomeDBManager, organizationId: string, name: string) {
  const known = await siteOf(db, organizationId);
  const account = await installationAccount(db);
  if (known) {
    if (name) { db.unwrapQueryResult(await db.updateOrg({ userId: account.id }, known.org_id, { name })); }
    await db.connection.query(`UPDATE twake_sites SET deleted_at = NULL WHERE organization_id = $1`, [organizationId]);
    return { site: { ...known, deleted: false }, created: false };
  }
  let lastError = "";
  for (const domain of siteDomainsOf(organizationId)) {
    const made = await inTransaction(db, async (m) => {
      const result = await db.addOrg(account, { name: name || organizationId, domain },
        { setUserAsOwner: false, useNewPlan: true }, m);
      if (result.status !== 200) { return { error: result.errMessage ?? String(result.status) }; }
      const orgId = result.data!.id;
      // Two deliveries at once: the first one written stays, the second rolls its site back
      const kept: { org_id: number }[] = await m.query(
        `INSERT INTO twake_sites (organization_id, org_id) VALUES ($1, $2)
          ON CONFLICT (organization_id) DO UPDATE SET organization_id = EXCLUDED.organization_id RETURNING org_id`,
        [organizationId, orgId]).then((r: any) => Array.isArray(r[0]) ? r[0] : r);
      if (kept[0].org_id !== orgId) { throw new RaceLost(); }
      return { orgId, domain };
    }).catch((err) => {
      if (err instanceof RaceLost) { return { raced: true as const }; }
      // checkSubdomainValidity throws on a domain Grist keeps: the next one is tried
      return { error: (err as Error).message };
    });
    if ("raced" in made) { return { site: (await siteOf(db, organizationId))!, created: false }; }
    if ("orgId" in made) {
      return { site: { organization_id: organizationId, org_id: made.orgId!, domain: made.domain!, deleted: false }, created: true };
    }
    lastError = made.error;
    log.warn(`twake: site of ${organizationId} not made as ${domain}: ${lastError}`);
  }
  throw new ApiError(`the site of the organization could not be made: ${lastError}`, 500);
}

class RaceLost extends Error {}

/** The people of a site who are its members, by e-mail: not its owners, not the guests of its documents */
async function membersOf(db: HomeDBManager, accountId: number, orgId: number): Promise<Set<string>> {
  const access = db.unwrapQueryResult(await db.getOrgAccess({ userId: accountId }, orgId));
  return new Set(access.users.filter((u) => u.access === "members").map((u) => u.email.toLowerCase()));
}

async function applyDelta(db: HomeDBManager, accountId: number, orgId: number, users: Record<string, "members" | null>) {
  if (!Object.keys(users).length) { return; }
  db.unwrapQueryResult(await db.updateOrgPermissions({ userId: accountId }, orgId, { users }));
}

type Changes = Record<string, "members" | null>;

/**
 * Why a departure disabled an account, which Grist shows her. A return lifts only this reason: an account an administrator
 * of Grist disabled stays so.
 */
const DISABLED_BY_ORGANIZATION = "account disabled by the organization";

/**
 * A person who leaves is disabled in the whole of Grist, and only her membership of the site goes: her documents, her
 * roles and the shares of others stay for her return. Not by Grist's change of rights, which gives what she owns to the
 * account of the installation and takes her other roles.
 */
async function leave(m: Queries, orgId: number, emails: string[]) {
  if (!emails.length) { return; }
  await m.query(`DELETE FROM group_users gu USING groups g, acl_rules a
    WHERE a.org_id = $1 AND a.group_id = g.id AND g.name = 'members' AND gu.group_id = g.id
      AND gu.user_id IN (SELECT user_id FROM logins WHERE email = ANY($2))`, [orgId, emails]);
  await disable(m, emails);
}

async function disable(m: Queries, emails: string[]) {
  if (!emails.length) { return; }
  await m.query(`UPDATE users SET disabled_at = now(), disabled_reason = $2
    WHERE id IN (SELECT user_id FROM logins WHERE email = ANY($1)) AND disabled_at IS NULL`,
  [emails, DISABLED_BY_ORGANIZATION]);
}

async function comeBack(m: Queries, emails: string[]) {
  if (!emails.length) { return; }
  await m.query(`UPDATE users SET disabled_at = NULL, disabled_reason = NULL
    WHERE id IN (SELECT user_id FROM logins WHERE email = ANY($1)) AND disabled_reason = $2`,
  [emails, DISABLED_BY_ORGANIZATION]);
}

/** Those of `emails` a departure left disabled */
async function away(m: Queries, emails: string[]): Promise<Set<string>> {
  if (!emails.length) { return new Set(); }
  const rows: { email: string }[] = await m.query(`SELECT l.email FROM logins l JOIN users u ON u.id = l.user_id
    WHERE l.email = ANY($1) AND u.disabled_at IS NOT NULL AND u.disabled_reason = $2`, [emails, DISABLED_BY_ORGANIZATION]);
  return new Set(rows.map((r) => r.email));
}

type Queries = { query: (sql: string, params: unknown[]) => Promise<any> };

/** Keeps the date of a change about a person in a site, unless a later one is kept; whether it was kept */
async function keepMemberDate(m: Queries, organizationId: string,
  email: string, at: Date): Promise<boolean> {
  const kept = await m.query(
    `INSERT INTO twake_site_members (organization_id, email, at) VALUES ($1, $2, $3)
      ON CONFLICT (organization_id, email) DO UPDATE SET at = EXCLUDED.at
      WHERE twake_site_members.at <= EXCLUDED.at RETURNING email`,
    [organizationId, email, at]).then((r: any) => Array.isArray(r[0]) ? r[0] : r);
  return kept.length > 0;
}

/**
 * Writes the changes about members dated `at`, and keeps that date per person: a change older than the one kept for her
 * changes nothing, as events are retried and arrive out of order. Returns what was written.
 */
async function writeMembers(db: HomeDBManager, site: Site, at: Date, named: string[],
  plan: (present: Set<string>, now: (email: string) => string, current: Set<string>) => Changes) {
  const account = await installationAccount(db);
  const users = await inTransaction(db, async (m) => {
    // One writer per site, so a date and its change are not interleaved with another's. The rights are written on
    // another connection of the pool: the wait is bounded, a writer that gives up is retried by the side service
    await m.query("SET LOCAL lock_timeout = '10s'");
    await m.query("SELECT 1 FROM twake_sites WHERE organization_id = $1 FOR UPDATE", [site.organization_id]);
    // An event retried after a change of e-mail still names the former one: she is read at her current e-mail
    await lockEmailChanges(m, true);
    const atNow = await currentEmails(m, named);
    const current = await membersOf(db, account.id, site.org_id);
    // A member still disabled by her departure has not come back: a return cut after her membership is finished
    const gone = await away(m, [...current]);
    const present = new Set([...current].filter((e) => !gone.has(e)));
    const users: Changes = {};
    for (const [email, role] of Object.entries(plan(present, (e) => atNow.get(e) ?? e, current))) {
      const kept = await keepMemberDate(m, site.organization_id, email, at);
      // Whoever leaves is disabled, a member of the site or not; an arrival changes only someone not present
      if (kept && (!role || !present.has(email))) { users[email] = role; }
    }
    // The account of the installation owns the site: a member with its e-mail would demote it
    delete users[(process.env.GRIST_DEFAULT_EMAIL ?? "").trim().toLowerCase()];
    const joining = Object.keys(users).filter((e) => users[e]);
    // Before this transaction holds rows of the members and their accounts, which Grist's change may read
    await applyDelta(db, account.id, site.org_id,
      Object.fromEntries(joining.filter((e) => !current.has(e)).map((e) => [e, "members" as const])));
    await leave(m, site.org_id, Object.keys(users).filter((e) => !users[e]));
    await comeBack(m, joining);
    return users;
  });
  // Grist's change of rights does it for the arrivals; once committed, so that a reader does not cache the count before
  if (Object.values(users).some((role) => !role)) { await db.caches?.invalidateOrgBillableMemberCount([site.org_id]); }
  return users;
}

const emails = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.every((e) => typeof e === "string" && e.includes("@"))) {
    throw new ApiError("a list of e-mails", 400);
  }
  return [...new Set(value.map((e: string) => e.trim().toLowerCase()))];
};

/**
 * The routes of the side service for the sites, under /twake-service/ like the others. Each one may be played again: the
 * same call gives the same site and the same members.
 */
export function addSiteEndpoints(app: express.Express, admin: express.RequestHandler[], db: () => HomeDBManager) {
  // A missing site is named: the side service tells it from a route Grist does not have
  const requiredSite = async (organizationId: string, res: express.Response) => {
    const site = await siteOf(db(), organizationId);
    if (!site) { res.status(404).json({ reason: "no_site" }); }
    return site;
  };

  // The site of an organization, made or renamed
  app.put("/twake-service/sites/:organizationId/", ...admin, expressWrap(async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const { site, created } = await ensureSite(db(), req.params.organizationId, name);
    res.status(created ? 201 : 200).json(site);
  }));

  app.get("/twake-service/sites/:organizationId/", ...admin, expressWrap(async (req, res) => {
    const site = await requiredSite(req.params.organizationId, res);
    if (!site) { return; }
    const account = await installationAccount(db());
    res.json({ ...site, members: [...await membersOf(db(), account.id, site.org_id)].sort() });
  }));

  // The complete list of the members of an organization, read at as_of: those missing join, those no longer in it leave
  app.put("/twake-service/sites/:organizationId/members/", ...admin, expressWrap(async (req, res) => {
    const site = await requiredSite(req.params.organizationId, res);
    if (!site) { return; }
    const told = site.deleted ? [] : emails(req.body?.members);
    const users = await writeMembers(db(), site, asOfParam(req.body?.as_of), told, (present, now, current) => {
      const wanted = new Set(told.map(now));
      // An organization that still exists empties its site one departure at a time, by the events of its members
      if (!site.deleted && !wanted.size && current.size) { throw new ApiError("an empty list of members", 400); }
      return Object.fromEntries([
        ...[...wanted].filter((e) => !present.has(e)).map((e) => [e, "members" as const]),
        // A member still away is taken out too, when the list no longer holds her
        ...[...current].filter((e) => !wanted.has(e)).map((e) => [e, null]),
      ]);
    });
    res.json({ added: Object.values(users).filter(Boolean).length, removed: Object.values(users).filter((r) => !r).length });
  }));

  // Who joined and who left the organization, at `at`
  app.post("/twake-service/sites/:organizationId/members/", ...admin, expressWrap(async (req, res) => {
    const organizationId = req.params.organizationId;
    const site = await siteOf(db(), organizationId);
    if (!site) {
      // The account is disabled or enabled again all the same, and the change dated: an older one does nothing later
      const at = asOfParam(req.body?.at);
      const add = emails(req.body?.add ?? []);
      const remove = emails(req.body?.remove ?? []);
      const installation = (process.env.GRIST_DEFAULT_EMAIL ?? "").trim().toLowerCase();
      await inTransaction(db(), async (m) => {
        await lockEmailChanges(m, true);
        const atNow = await currentEmails(m, [...add, ...remove]);
        const kept = async (list: string[]) => {
          const dated: string[] = [];
          for (const email of list.map((e) => atNow.get(e) ?? e)) {
            if (email !== installation && await keepMemberDate(m, organizationId, email, at)) { dated.push(email); }
          }
          return dated;
        };
        // A person named in both leaves, as with a site
        await comeBack(m, await kept(add));
        await disable(m, await kept(remove));
      });
      res.status(404).json({ reason: "no_site" });
      return;
    }
    const add = site.deleted ? [] : emails(req.body?.add ?? []);
    const remove = emails(req.body?.remove ?? []);
    await writeMembers(db(), site, asOfParam(req.body?.at), [...add, ...remove], (_current, now) => Object.fromEntries([
      ...add.map((e) => [now(e), "members" as const]),
      ...remove.map((e) => [now(e), null]),
    ]));
    res.json({});
  }));

  /**
   * The organization is deleted: its members leave the site, its documents stay with their owners and their
   * accesses. The site is kept, marked, and comes back if the organization does.
   */
  app.delete("/twake-service/sites/:organizationId/", ...admin, expressWrap(async (req, res) => {
    const site = await requiredSite(req.params.organizationId, res);
    if (!site) { return; }
    const account = await installationAccount(db());
    // Its people leave with the mark of the deletion, or none of them does
    await inTransaction(db(), async (m) => {
      await m.query("SET LOCAL lock_timeout = '10s'");
      await m.query("SELECT 1 FROM twake_sites WHERE organization_id = $1 FOR UPDATE", [site.organization_id]);
      await leave(m, site.org_id, [...await membersOf(db(), account.id, site.org_id)]);
      await m.query(
        `UPDATE twake_sites SET deleted_at = COALESCE(deleted_at, now()) WHERE organization_id = $1`, [site.organization_id]);
    });
    await db().caches?.invalidateOrgBillableMemberCount([site.org_id]);
    res.status(204).end();
  }));
}

/** The organization of the Workplace whose site holds a document; null in a personal site */
export async function organizationOfDoc(db: HomeDBManager, docId: string): Promise<string | null> {
  const rows: { organization_id: string }[] = await db.connection.query(
    `SELECT s.organization_id FROM docs d JOIN workspaces w ON w.id = d.workspace_id
       JOIN twake_sites s ON s.org_id = w.org_id WHERE d.id = $1`, [docId]);
  return rows[0]?.organization_id ?? null;
}

/**
 * A person of an organization joins its site, if it has one and she is not in it yet, at her creation from
 * user.created. Not at a session: the organization a person had at her login stays in Grist after she leaves it.
 * Dated like the other changes of members: a replay older than her departure changes nothing.
 */
export async function joinSite(db: HomeDBManager, organizationId: string, email: string, at: Date) {
  const site = await siteOf(db, organizationId);
  if (!site || site.deleted || await isSiteMember(db, site.org_id, email)) { return false; }
  const users = await writeMembers(db, site, at, [email.toLowerCase()],
    (_current, now) => ({ [now(email.toLowerCase())]: "members" }));
  return Object.keys(users).length > 0;
}

/** Whether a person is in a site by a role of the site itself, not as a guest of one of its documents */
export async function isSiteMember(db: HomeDBManager, orgId: number, email: string): Promise<boolean> {
  const rows: unknown[] = await db.connection.query(
    `SELECT 1 FROM acl_rules a JOIN groups g ON g.id = a.group_id JOIN group_users gu ON gu.group_id = g.id
       JOIN logins l ON l.user_id = gu.user_id
      WHERE a.org_id = $1 AND g.name <> 'guests' AND l.email = lower($2) LIMIT 1`, [orgId, email]);
  return rows.length > 0;
}
