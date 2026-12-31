import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { accessRemoval } from "app/server/lib/twake/driveSteps";
import { bareInstance } from "app/server/lib/twake/events";
import { installationAccount } from "app/server/lib/twake/sites";
import {
  authorIdOf, currentEmails, inTransaction, lockEmailChanges, OPTIONS, ownerIdOf, Person, peopleByIds,
} from "app/server/lib/twake/store";

import { randomUUID } from "crypto";
import { EntityManager } from "typeorm";

/**
 * The grants of the side service on Grist: a source of members (a shared
 * drive, a group of an organization) is two team groups of Grist, its members
 * who write and those who only read; a grant poses them in the roles of a
 * document. Grist then gives the accesses itself, the strongest one when a
 * person has several.
 */

export interface Member {
  /** Empty for a member of a drive invited by her instance alone */
  email: string;
  sub?: string | null;
  workplace_fqdn?: string | null;
  read_only?: boolean;
}

export interface GrantRow {
  id: string;
  doc_id: string;
  source_kind: string;
  source_id: string;
  organization_id: string | null;
  external_id: string | null;
  owner_instance: string | null;
  name: string | null;
  role: string;
  /** Set while the document is still to enter the workspace of the drive */
  move_pending_at?: Date | null;
}

/** A grant as the side service reads it, in the shape of the grants of Docs */
export const grantOf = (g: GrantRow) => ({
  id: g.id, document_id: g.doc_id, source_kind: g.source_kind, source_id: g.source_id,
  organization_id: g.organization_id, external_id: g.external_id, owner_instance: g.owner_instance,
  name: g.name ?? undefined, role: g.role,
});

/** The role group of Grist where each team of a grant goes: who writes gets the role of the grant, who reads views */
const roleGroupsOf = (role: string) => ({ write: role === "reader" ? "viewers" : "editors", read: "viewers" });

async function sourceTeams(m: EntityManager, kind: string, id: string): Promise<{ write: number, read: number }> {
  const found = await m.query(`SELECT team_write, team_read FROM twake_sources WHERE source_kind = $1 AND source_id = $2`,
    [kind, id]);
  if (found.length) { return { write: found[0].team_write, read: found[0].team_read }; }
  // A team name is unique in the whole installation: the kind and the id of the source make it so
  const team = async (side: string) => (await m.query(
    `INSERT INTO groups (name, type) VALUES ($1, 'team') RETURNING id`, [`${kind}:${id}:${side}`]))[0].id as number;
  const teams = { write: await team("write"), read: await team("read") };
  await m.query(`INSERT INTO twake_sources (source_kind, source_id, team_write, team_read) VALUES ($1, $2, $3, $4)`,
    [kind, id, teams.write, teams.read]);
  return teams;
}

async function roleGroupId(m: EntityManager, docId: string, name: string): Promise<number> {
  const rows = await m.query(
    `SELECT g.id FROM acl_rules a JOIN groups g ON g.id = a.group_id WHERE a.doc_id = $1 AND g.name = $2`, [docId, name]);
  if (!rows.length) { throw new Error(`no ${name} group for ${docId}`); }
  return rows[0].id;
}

async function link(m: EntityManager, group: number, team: number, on: boolean) {
  if (on) {
    await m.query(`INSERT INTO group_groups (group_id, subgroup_id) SELECT $1, $2
      WHERE NOT EXISTS (SELECT 1 FROM group_groups WHERE group_id = $1 AND subgroup_id = $2)`, [group, team]);
  } else {
    await m.query(`DELETE FROM group_groups WHERE group_id = $1 AND subgroup_id = $2`, [group, team]);
  }
}

async function attach(m: EntityManager, g: GrantRow, on: boolean) {
  const teams = await sourceTeams(m, g.source_kind, g.source_id);
  const groups = roleGroupsOf(g.role);
  await link(m, await roleGroupId(m, g.doc_id, groups.write), teams.write, on);
  await link(m, await roleGroupId(m, g.doc_id, groups.read), teams.read, on);
}

/** Poses the teams of a shared drive in the roles of its workspace (its members who write edit, the others view), or takes them off */
export async function attachDriveTeams(m: EntityManager, workspaceId: number, sharingId: string, on = true) {
  const teams = await sourceTeams(m, "shared_drive", sharingId);
  const group = async (name: string): Promise<number> => {
    const rows = await m.query(`SELECT g.id FROM acl_rules a JOIN groups g ON g.id = a.group_id
      WHERE a.workspace_id = $1 AND g.name = $2`, [workspaceId, name]);
    if (!rows.length) { throw new Error(`no ${name} group for workspace ${workspaceId}`); }
    return rows[0].id;
  };
  await link(m, await group("editors"), teams.write, on);
  await link(m, await group("viewers"), teams.read, on);
}

/** Poses the grant of a source on a document, or updates its role; true when it is new. */
export async function poseGrant(m: EntityManager, docId: string, data: Omit<GrantRow, "id" | "doc_id">) {
  const existing: GrantRow[] = await m.query(
    `SELECT * FROM twake_grants WHERE doc_id = $1 AND source_kind = $2 AND source_id = $3 FOR UPDATE`,
    [docId, data.source_kind, data.source_id]);
  if (existing.length) {
    const before = existing[0];
    if (before.role !== data.role) { await attach(m, before, false); }
    await m.query(`UPDATE twake_grants SET role = $2, name = $3, owner_instance = $4 WHERE id = $1`,
      [before.id, data.role, data.name ?? before.name, data.owner_instance ?? before.owner_instance]);
    const after = { ...before, role: data.role };
    await attach(m, after, true);
    return { grant: after, created: false };
  }
  const grant: GrantRow = { id: randomUUID(), doc_id: docId, ...data };
  await m.query(`INSERT INTO twake_grants (id, doc_id, source_kind, source_id, organization_id, external_id,
    owner_instance, name, role) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [grant.id, docId, grant.source_kind, grant.source_id, grant.organization_id, grant.external_id,
      grant.owner_instance, grant.name, grant.role]);
  await attach(m, grant, true);
  return { grant, created: true };
}

export async function removeGrant(m: EntityManager, grant: GrantRow) {
  await attach(m, grant, false);
  await m.query(`DELETE FROM twake_grants WHERE id = $1`, [grant.id]);
}

/**
 * Ties the teams of the grants of a document back to its groups. Grist empties the member groups of a document when
 * its owner limits what it inherits (maxInheritedRole), and it does not know the teams it drops.
 */
export async function relinkGrants(m: EntityManager, docId: string) {
  for (const g of await grantsOf(m, { docId })) { await attach(m, g, true); }
}

export const grantsOf = (m: EntityManager, where: { docId?: string, kind?: string, id?: string }): Promise<GrantRow[]> =>
  m.query(`SELECT * FROM twake_grants WHERE ($1::text IS NULL OR doc_id = $1)
    AND ($2::text IS NULL OR source_kind = $2) AND ($3::text IS NULL OR source_id = $3) ORDER BY doc_id, id`,
  [where.docId ?? null, where.kind ?? null, where.id ?? null]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One grant by its id; an id that is not a uuid names none */
export async function grantById(m: EntityManager, id: string): Promise<GrantRow | null> {
  if (!UUID.test(id)) { return null; }
  return (await m.query(`SELECT * FROM twake_grants WHERE id = $1`, [id]))[0] ?? null;
}

/** A member of a source as its row keeps her; `email` and `workplace_fqdn` are empty when unknown */
interface MemberRow {
  email: string;
  workplace_fqdn: string;
  read_only: boolean;
  removed: boolean;
  at: Date;
}

interface Source { kind: string; id: string }

const identityOf = (x: Member) => ({
  email: x.email.toLowerCase(), workplace_fqdn: x.workplace_fqdn ? bareInstance(x.workplace_fqdn) : "",
});

/**
 * The person of Grist a member of a source stands for, if she has a user. A member of a drive is recognised by her
 * instance first, when one person is on it: the drive holds the e-mail of her invitation, which may change. An
 * e-mail never joins two instances: "elsewhere" says that of the row is the e-mail of a person on another one, who
 * takes nothing from it.
 */
async function userOfRow(m: EntityManager, kind: string,
  row: MemberRow): Promise<{ id: number, email: string } | "elsewhere" | null> {
  const instance = `lower(${OPTIONS} -> 'ssoExtraInfo' ->> 'workplaceFqdn')`;
  const select = `SELECT u.id, l.email, ${instance} AS instance FROM users u JOIN logins l ON l.user_id = u.id WHERE `;
  const onDrive = kind === "shared_drive" && Boolean(row.workplace_fqdn);
  if (onDrive) {
    const onInstance = await m.query(`${select}${instance} = $1`, [row.workplace_fqdn]);
    if (onInstance.length === 1) { return onInstance[0]; }
  }
  const byEmail = row.email ? (await m.query(`${select}l.email = $1`, [row.email]))[0] ?? null : null;
  return onDrive && byEmail?.instance && byEmail.instance !== row.workplace_fqdn ? "elsewhere" : byEmail;
}

/** The people of a source as the team groups hold them: the members not removed */
async function syncTeams(db: HomeDBManager, m: EntityManager, kind: string, id: string) {
  const teams = await sourceTeams(m, kind, id);
  const rows: MemberRow[] = await m.query(
    `SELECT * FROM twake_source_members WHERE source_kind = $1 AND source_id = $2 AND NOT removed`, [kind, id]);
  await m.query(`DELETE FROM group_users WHERE group_id = ANY($1)`, [[teams.write, teams.read]]);
  for (const row of rows) {
    // A member who never signed in to Grist gets her user there, as a share by e-mail does. Without an e-mail there
    // is nobody to make: she gets the access when her instance is made known
    const user = await userOfRow(m, kind, row);
    if (user === "elsewhere") { continue; }
    const userId = user?.id
      ?? (row.email ? (await db.getUserByLoginWithRetry(row.email, { manager: m })).id : null);
    if (userId === null) { continue; }
    await m.query(`INSERT INTO group_users (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [row.read_only ? teams.read : teams.write, userId]);
  }
}

/** The site of a workspace: owned by a person for a personal site, by nobody for a team site */
export async function siteOwnerOf(db: HomeDBManager, workspaceId: number): Promise<{ owner_id: number | null } | null> {
  const rows: { owner_id: number | null }[] = await db.connection.query(
    `SELECT o.owner_id FROM workspaces w JOIN orgs o ON o.id = w.org_id WHERE w.id = $1`, [workspaceId]);
  return rows[0] ?? null;
}

/** Who acts on a workspace: the owner of its personal site, else the account of the installation, which owns team sites */
export async function actorOf(db: HomeDBManager, workspaceId: number): Promise<number | null> {
  const site = await siteOwnerOf(db, workspaceId);
  if (!site) { return null; }
  return site.owner_id ?? (await installationAccount(db)).id;
}

/**
 * The owner of a drive: its owner_email, else the one person on the instance that owns it; null when unknown.
 * shortcut: once an instance names its first holder only (twake_instance_holders), this must ask for that holder too.
 */
export async function driveOwnerEmail(db: HomeDBManager,
  drive: { owner_email: string | null, owner_instance: string | null }): Promise<string | null> {
  if (drive.owner_email) { return drive.owner_email; }
  const id = await authorIdOf(db, drive.owner_instance!);
  return id ? (await db.getUser(id))?.loginEmail ?? null : null;
}

/**
 * Leaves the documents of the workspace of a drive, those in the trash included, to what they inherit from it, for the
 * people who leave it (`leaving` null: all but the owner of the drive).
 */
export async function removeDocAccesses(db: HomeDBManager, m: EntityManager, workspaceId: number,
  ownerEmail: string | null, leaving: string[] | null, nobodyOwns = false) {
  const site = await siteOwnerOf(db, workspaceId);
  // Without knowing who the owner is in a team site, taking off everyone would take her documents from her
  if (!site || (!leaving && !ownerEmail && !nobodyOwns && site.owner_id === null)) { return; }
  const actorId = (await actorOf(db, workspaceId))!;
  // Nobody is left to close the public links of a drive nobody owns: they go with its members
  const keep = { email: ownerEmail,
    ids: nobodyOwns ? [actorId] : [actorId, db.getEveryoneUserId(), db.getAnonymousUserId()] };
  const docs: { id: string }[] = await db.connection.query(
    `SELECT id FROM docs WHERE workspace_id = $1 AND trunk_id IS NULL`, [workspaceId]);
  for (const { id } of docs) {
    const viewerId = await ownerIdOf(db, id);
    if (!viewerId) { continue; }
    const as = (userId: number) => ({ urlId: id, userId, showAll: true });
    const access = db.unwrapQueryResult(await db.getDocAccess(as(viewerId)));
    const users = accessRemoval(access.users, keep, leaving);
    if (!users) { continue; }
    // A document cut from its workspace is out of reach of the actor: another of its owners acts on it
    let byId = access.users.find((u) => u.access === "owners" && !(u.email in users))?.id;
    if (!byId) {
      // Its owners all leave: it goes back under the workspace, or nobody would reach it
      if (access.maxInheritedRole !== "owners") {
        db.unwrapQueryResult(await db.updateDocPermissions(as(viewerId), { maxInheritedRole: "owners" }));
        await relinkGrants(m, id);
      }
      byId = actorId;
    }
    db.unwrapQueryResult(await db.updateDocPermissions(as(byId), { users }));
  }
}

/**
 * The members who left a drive still shared lose the documents of its workspace, those they made too. `emails` are the
 * e-mails of Grist of the people the change took off, none a live row still stands for.
 */
async function leaveDriveDocs(db: HomeDBManager, m: EntityManager, kind: string, id: string, emails: string[],
  emptied = false, endedOwner?: string) {
  if (kind !== "shared_drive" || !emails.length) { return; }
  const drive: {
    workspace_id: number, owner_email: string | null, owner_instance: string | null, of_organization: boolean | null,
  }[] = await m.query(`SELECT workspace_id, owner_email, owner_instance, of_organization FROM twake_drives
      WHERE sharing_id = $1 AND state = 'live' AND workspace_id IS NOT NULL`, [id]);
  if (!drive.length) { return; }
  let ownerEmail = drive[0].of_organization ? null : drive[0].owner_email;
  // The end of a drive empties its list, its owner included: in a team site, the list is acted on once she is known.
  // The drive of an organization has none
  if (emptied && !drive[0].of_organization) {
    ownerEmail = endedOwner ?? await driveOwnerEmail(db, drive[0]);
    if (!ownerEmail && (await siteOwnerOf(db, drive[0].workspace_id))?.owner_id === null) { return; }
  }
  await removeDocAccesses(db, m, drive[0].workspace_id, ownerEmail, emails);
}

/**
 * The owner of an ended drive of a person leaves its teams with everyone, and gets by herself what she reached through
 * them; in a team site, its workspace too.
 */
async function keepOwnerDocs(db: HomeDBManager, m: EntityManager, id: string, email: string) {
  const drive: {
    workspace_id: number | null, owner_email: string | null, owner_instance: string | null, state: string,
  }[] = await m.query(
    `SELECT workspace_id, owner_email, owner_instance, state FROM twake_drives WHERE sharing_id = $1`, [id]);
  const workspaceId = drive[0]?.workspace_id;
  if (workspaceId && (await siteOwnerOf(db, workspaceId))?.owner_id === null) {
    const actor = { userId: (await installationAccount(db)).id };
    db.unwrapQueryResult(await db.updateWorkspacePermissions(actor, workspaceId, { users: { [email]: "owners" } }));
    // drive.removed could not do it with nobody to name her
    if (drive[0].state !== "live" && !(await driveOwnerEmail(db, drive[0]))) {
      await removeDocAccesses(db, m, workspaceId, email, null);
    }
  }
  const grants: GrantRow[] = await m.query(
    `SELECT * FROM twake_grants WHERE source_kind = 'shared_drive' AND source_id = $1`, [id]);
  for (const grant of grants) {
    const ownerId = await ownerIdOf(db, grant.doc_id);
    if (!ownerId) { continue; }
    const scope = { urlId: grant.doc_id, userId: ownerId, showAll: true };
    const access = db.unwrapQueryResult(await db.getDocAccess(scope));
    if (access.users.some(u => u.access && u.email.toLowerCase() === email)) { continue; }
    const role = grant.role === "reader" ? "viewers" : "editors";
    db.unwrapQueryResult(await db.updateDocPermissions(scope, { users: { [email]: role } }));
  }
}

const isOrganizationDrive = async (m: EntityManager, id: string): Promise<boolean> => Boolean((await m.query(
  `SELECT of_organization FROM twake_drives WHERE sharing_id = $1`, [id]))[0]?.of_organization);

/** Ties the teams again after a person is known on an instance that a source names */
export async function syncInstance(db: HomeDBManager, instance: string) {
  await inTransaction(db, async (m) => {
    const sources: { source_kind: string, source_id: string }[] = await m.query(
      `SELECT s.source_kind, s.source_id FROM twake_sources s WHERE s.source_kind = 'shared_drive' AND EXISTS
        (SELECT 1 FROM twake_source_members x WHERE x.source_kind = s.source_kind AND x.source_id = s.source_id
          AND x.workplace_fqdn = $1 AND NOT x.removed) ORDER BY s.source_id FOR UPDATE`, [bareInstance(instance)]);
    for (const s of sources) { await syncTeams(db, m, s.source_kind, s.source_id); }
  });
}

/**
 * The rows that stand for the member an item names. A member of a shared drive is recognised by her instance first,
 * then by her e-mail, which never joins two instances: it is unique, so told on another instance it is the same person,
 * who changed instance. A group names its members by e-mail.
 */
function memberRows(kind: string, rows: MemberRow[], item: { email: string, workplace_fqdn: string },
  adding: boolean): MemberRow[] {
  const byEmail = rows.filter((r) => item.email && r.email === item.email);
  if (kind !== "shared_drive") { return byEmail; }
  const onInstance = rows.filter((r) => item.workplace_fqdn && r.workplace_fqdn === item.workplace_fqdn);
  const exact = onInstance.filter((r) => r.email === item.email);
  if (exact.length) { return exact; }
  const live = onInstance.filter((r) => !r.removed);
  // Stack keeps one row per e-mail: an addition under another one is a second row, so that the removal of either
  // leaves the other
  if (onInstance.length && !(adding && live.length)) { return live.length ? live : onInstance; }
  const without = byEmail.filter((r) => !r.workplace_fqdn);
  return item.workplace_fqdn || without.length ? without : byEmail;
}

/** Writes one member of a source, unless a newer change already decided about her; returns the rows that stand for her */
async function writeMember(m: EntityManager, source: Source, rows: MemberRow[], x: Member, at: Date,
  removed: boolean): Promise<MemberRow[]> {
  const item = identityOf(x);
  let found = memberRows(source.kind, rows, item, !removed);
  if (removed && source.kind === "shared_drive") {
    // Stack tells the removal of each revoked e-mail: the row left under another e-mail of the instance stays. An old
    // row of that e-mail without an instance goes too
    found = [...new Set([...found, ...rows.filter((r) => item.email && r.email === item.email && !r.workplace_fqdn)])];
  } else if (source.kind === "shared_drive"
    && found.every((r) => r.removed && r.email !== item.email && r.at.getTime() <= at.getTime())) {
    // Invited back under another name: a row of its own, that its removal finds
    found = [];
  } else if (found.length > 1) {
    found = [found.reduce((a, b) => (a.at.getTime() >= b.at.getTime() ? a : b))];
  }
  if (!found.length) {
    const row = { ...item, read_only: Boolean(x.read_only), removed, at };
    await m.query(`INSERT INTO twake_source_members (source_kind, source_id, email, workplace_fqdn, read_only, removed, at)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (source_kind, source_id, email, workplace_fqdn) DO UPDATE SET read_only = EXCLUDED.read_only,
        removed = EXCLUDED.removed, at = EXCLUDED.at WHERE twake_source_members.at <= EXCLUDED.at`,
    [source.kind, source.id, row.email, row.workplace_fqdn, row.read_only, removed, at]);
    return [row];
  }
  for (const row of found) {
    if (row.at.getTime() > at.getTime()) { continue; }
    const before = [row.email, row.workplace_fqdn];
    const email = found.length === 1 && item.email ? item.email : row.email;
    const fqdn = item.workplace_fqdn || row.workplace_fqdn;
    const taken = rows.some((r) => r !== row && r.email === email && r.workplace_fqdn === fqdn);
    Object.assign(row, taken ? {} : { email, workplace_fqdn: fqdn },
      { read_only: removed ? row.read_only : Boolean(x.read_only), removed, at });
    await m.query(`UPDATE twake_source_members SET email = $5, workplace_fqdn = $6, read_only = $7, removed = $8, at = $9
      WHERE source_kind = $1 AND source_id = $2 AND email = $3 AND workplace_fqdn = $4`,
    [source.kind, source.id, ...before, row.email, row.workplace_fqdn, row.read_only, removed, at]);
  }
  return found;
}

/** The items of a full list, once each, those a row names exactly first: none takes the row of another */
function exactFirst(rows: MemberRow[], members: Member[]): Member[] {
  const key = (x: { email: string, workplace_fqdn: string }) => `${x.email}\n${x.workplace_fqdn}`;
  const unique = new Map(members.map((x) => [key(identityOf(x)), x]));
  const known = new Set(rows.map(key));
  return [...unique].sort(([a], [b]) => Number(!known.has(a)) - Number(!known.has(b))).map(([, x]) => x);
}

const rowsOf = async (m: EntityManager, source: Source): Promise<MemberRow[]> => (await m.query(
  `SELECT email, workplace_fqdn, read_only, removed, at FROM twake_source_members
    WHERE source_kind = $1 AND source_id = $2`, [source.kind, source.id]))
  .map((r: any) => ({ ...r, at: new Date(r.at) }));

export interface Change { emails: string[], removed: string[] }

/** The members at the e-mail each holds now: a list may still name a former one, which must not get an account */
async function atCurrentEmails(m: EntityManager, members: Member[]): Promise<Member[]> {
  await lockEmailChanges(m, true);
  const current = await currentEmails(m, members.map((x) => x.email.toLowerCase()));
  return members.map((x) => ({ ...x, email: current.get(x.email.toLowerCase()) ?? x.email }));
}

/** The rows of a former e-mail of a person, moved to her current one, and the teams of their sources tied again */
export async function moveMemberRows(db: HomeDBManager, m: EntityManager, previous: string, current: string) {
  const rows: (MemberRow & Record<"source_kind" | "source_id", string>)[] = await m.query(
    `SELECT * FROM twake_source_members WHERE email = $1 ORDER BY source_kind, source_id FOR UPDATE`, [previous]);
  const sources = new Map<string, Source>();
  for (const row of rows) {
    const where = `source_kind = $1 AND source_id = $2 AND workplace_fqdn = $3 AND email = $4`;
    const key = [row.source_kind, row.source_id, row.workplace_fqdn];
    const [taken] = await m.query(`SELECT read_only, removed, at FROM twake_source_members WHERE ${where} FOR UPDATE`,
      [...key, current]);
    if (taken) {
      // One row stays: live if either was, with the stronger right of the live ones, at the later date
      const live = [taken, row].filter((r) => !r.removed);
      const readOnly = (live.length ? live : [taken, row]).every((r) => r.read_only);
      const at = new Date(Math.max(new Date(taken.at).getTime(), new Date(row.at).getTime()));
      await m.query(`UPDATE twake_source_members SET read_only = $5, removed = $6, at = $7 WHERE ${where}`,
        [...key, current, readOnly, taken.removed && row.removed, at]);
      await m.query(`DELETE FROM twake_source_members WHERE ${where}`, [...key, previous]);
    } else {
      await m.query(`UPDATE twake_source_members SET email = $5 WHERE ${where}`, [...key, previous, current]);
    }
    sources.set(`${row.source_kind}\n${row.source_id}`, { kind: row.source_kind, id: row.source_id });
  }
  for (const s of sources.values()) { await syncTeams(db, m, s.kind, s.id); }
}

/**
 * The e-mails of Grist of the people a change wrote and removed. A person one of the live rows still stands for is not
 * reported removed, whichever row of theirs went.
 */
async function reportOf(m: EntityManager, kind: string, written: MemberRow[], gone: MemberRow[],
  live: MemberRow[]): Promise<Change> {
  const known = new Map<MemberRow, string>();
  const emailsOf = async (rows: MemberRow[]) => {
    for (const row of rows) {
      if (!known.has(row)) {
        const user = await userOfRow(m, kind, row);
        known.set(row, user === "elsewhere" ? "" : user?.email ?? row.email);
      }
    }
    return [...new Set(rows.map((row) => known.get(row)!).filter(Boolean))];
  };
  const emails = await emailsOf(written);
  const removed = await emailsOf(gone);
  const stays = new Set(removed.length ? await emailsOf(live) : []);
  return { emails, removed: removed.filter((e) => !stays.has(e)) };
}

/**
 * The complete list of the members of a source, read at `asOf`: null when a
 * newer list was already given. A member left out whose row is older is
 * removed; a row newer than `asOf` is a change made while the list was read.
 * `owner` is named with the empty list of an ended drive of a person.
 */
export async function writeMembers(db: HomeDBManager, m: EntityManager, kind: string, id: string, told: Member[],
  asOf: Date, owner?: Member): Promise<(Change & { newlyGone: string[] }) | null> {
  const members = await atCurrentEmails(m, told);
  const [ownerNow] = owner ? await atCurrentEmails(m, [owner]) : [];
  await sourceTeams(m, kind, id);
  const source = await m.query(
    `SELECT members_as_of FROM twake_sources WHERE source_kind = $1 AND source_id = $2 FOR UPDATE`, [kind, id]);
  const last = source[0]?.members_as_of;
  if (last && asOf.getTime() < new Date(last).getTime()) { return null; }
  const rows = await rowsOf(m, { kind, id });
  const listed = new Set<MemberRow>();
  // A list read before the removal of an instance must not give it back under an e-mail that removal left without a
  // row of its own. A row left under another e-mail keeps the instance
  const present = new Set(rows.filter((r) => !r.removed).map((r) => r.workplace_fqdn));
  const removedSince = new Set(kind === "shared_drive"
    ? rows.filter((r) => r.removed && r.at.getTime() > asOf.getTime()).map((r) => r.workplace_fqdn)
      .filter((fqdn) => fqdn && !present.has(fqdn))
    : []);
  for (const x of exactFirst(rows, members.filter((x) => !removedSince.has(identityOf(x).workplace_fqdn)))) {
    const others = rows.filter((r) => !listed.has(r));
    for (const row of await writeMember(m, { kind, id }, others, x, asOf, false)) {
      if (!rows.includes(row)) { rows.push(row); }
      listed.add(row);
    }
  }
  const ends = kind === "shared_drive" && !listed.size && ownerNow && !(await isOrganizationDrive(m, id));
  const ending = ends ? memberRows(kind, rows, identityOf(ownerNow!), false) : [];
  if (ends && !ending.length) {
    // An owner no list named leaves by this one all the same, so that a later one finds her gone
    const row = { ...identityOf(ownerNow!), read_only: false, removed: false, at: new Date(0) };
    await m.query(`INSERT INTO twake_source_members (source_kind, source_id, email, workplace_fqdn, read_only, removed, at)
      VALUES ($1, $2, $3, $4, false, false, $5) ON CONFLICT DO NOTHING`, [kind, id, row.email, row.workplace_fqdn, row.at]);
    rows.push(row);
    ending.push(row);
  }
  const gone = rows.filter((r) => !listed.has(r) && !r.removed && r.at.getTime() < asOf.getTime());
  for (const row of gone) {
    await m.query(`UPDATE twake_source_members SET removed = true, at = $5
      WHERE source_kind = $1 AND source_id = $2 AND email = $3 AND workplace_fqdn = $4`,
    [kind, id, row.email, row.workplace_fqdn, asOf]);
  }
  // Removed by this same list before, so that a list delivered again names the members it removed
  const again = rows.filter((r) => r.removed && r.at.getTime() === asOf.getTime());
  await m.query(`UPDATE twake_sources SET members_as_of = $3 WHERE source_kind = $1 AND source_id = $2`, [kind, id, asOf]);
  await syncTeams(db, m, kind, id);
  const report = await reportOf(m, kind, [...listed], [...gone, ...again], [...listed]);
  // Whatever a removal does once takes these: a list delivered again removes nobody
  const newlyGone = (await reportOf(m, kind, [], gone, [...listed])).removed;
  // Once: by the list that takes her off, so that a later one gives back nothing she lost since
  const [endedOwner] = (await reportOf(m, kind, [], gone.filter((r) => ending.includes(r)), [])).removed;
  await leaveDriveDocs(db, m, kind, id, newlyGone, !listed.size, endedOwner);
  if (endedOwner) { await keepOwnerDocs(db, m, id, endedOwner); }
  return { ...report, newlyGone };
}

/** Members added to or removed from a source at `at`: a member whose row is newer is left as she is. */
export async function changeMembers(db: HomeDBManager, m: EntityManager, kind: string, id: string,
  told: { add: Member[], remove: Member[] }, at: Date): Promise<Change> {
  const add = await atCurrentEmails(m, told.add);
  const adding = new Set(add.map((x) => x.email));
  // The former e-mail a change takes back with the current one it adds is a person who changed e-mail: her row stays
  const remove = (await atCurrentEmails(m, told.remove))
    .filter((x, i) => !(adding.has(x.email) && x.email !== told.remove[i].email.toLowerCase()));
  const change = { add, remove };
  await sourceTeams(m, kind, id);
  const source = await m.query(`SELECT members_as_of FROM twake_sources WHERE source_kind = $1 AND source_id = $2
    FOR UPDATE`, [kind, id]);
  const last = source[0]?.members_as_of;
  const rows = await rowsOf(m, { kind, id });
  const write = async (x: Member, removed: boolean): Promise<MemberRow[]> => {
    if (last && at.getTime() < new Date(last).getTime()) {
      return [{ ...identityOf(x), read_only: Boolean(x.read_only), removed, at }];
    }
    const written = await writeMember(m, { kind, id }, rows, x, at, removed);
    rows.push(...written.filter((r) => !rows.includes(r)));
    return written;
  };
  const added: MemberRow[] = [];
  const removed: MemberRow[] = [];
  for (const x of change.add) {
    const written = await write(x, false);
    added.push(...written);
    if (kind !== "shared_drive" || (last && at.getTime() <= new Date(last).getTime())) { continue; }
    // Stack keeps one row per e-mail of a drive: when it tells an e-mail on another instance, it tells no removal for
    // the former one
    const former = rows.filter((r) => !written.includes(r) && !r.removed && r.at.getTime() < at.getTime()
      && r.email && written.some((w) => w.email === r.email));
    for (const row of former) {
      await m.query(`UPDATE twake_source_members SET removed = true, at = $5
        WHERE source_kind = $1 AND source_id = $2 AND email = $3 AND workplace_fqdn = $4`,
      [kind, id, row.email, row.workplace_fqdn, at]);
      Object.assign(row, { removed: true, at });
    }
    removed.push(...former);
  }
  for (const x of change.remove) { removed.push(...await write(x, true)); }
  await syncTeams(db, m, kind, id);
  const live = rows.filter((r) => !r.removed);
  // The rows it names that are off once it is applied: a removal older than what is known of them leaves them on
  const left = removed.filter((r) => rows.includes(r) && r.removed);
  await leaveDriveDocs(db, m, kind, id, (await reportOf(m, kind, [], left, live)).removed);
  return reportOf(m, kind, added, removed, live);
}

/** The members of a source, as a grant keeps those it was last reported with */
export const listOf = async (m: EntityManager, kind: string, id: string): Promise<string> => (await m.query(
  `SELECT coalesce(json_agg(json_build_array(email, workplace_fqdn, read_only) ORDER BY email, workplace_fqdn)::text,
    '[]') AS list
    FROM twake_source_members WHERE source_kind = $1 AND source_id = $2 AND NOT removed`, [kind, id]))[0].list;

/**
 * The grants of a source a full list read at `asOf` is reported on, as Docs does: those whose members are not the ones
 * they were last reported with, a new grant included, and those this same list was reported on, as it is then
 * delivered again. Within the transaction that wrote the members.
 */
export async function grantsToReport(m: EntityManager, kind: string, id: string, asOf: Date): Promise<GrantRow[]> {
  const result = await m.query(`UPDATE twake_grants SET reported_members = $3, reported_at = $4
    WHERE source_kind = $1 AND source_id = $2 AND (reported_members IS DISTINCT FROM $3 OR reported_at = $4)
    RETURNING *`, [kind, id, await listOf(m, kind, id), asOf]);
  // On Postgres, TypeORM gives an UPDATE as [rows, count]
  return Array.isArray(result[0]) ? result[0] : result;
}

/** A member event is reported on every grant: those up to date with `before` still are after it */
export async function keepReported(m: EntityManager, kind: string, id: string, before: string) {
  await m.query(`UPDATE twake_grants SET reported_members = $4
    WHERE source_kind = $1 AND source_id = $2 AND reported_members = $3`, [kind, id, before, await listOf(m, kind, id)]);
}

/** The people of a grant, by e-mail, with the role they hold on the document through it */
export async function teamPeople(db: HomeDBManager, docId: string): Promise<Map<number, string>> {
  const rows: { user_id: number, role: string, side: string }[] = await db.connection.query(
    `SELECT gu.user_id, g.role, CASE WHEN gu.group_id = s.team_write THEN 'write' ELSE 'read' END AS side
      FROM twake_grants g JOIN twake_sources s ON s.source_kind = g.source_kind AND s.source_id = g.source_id
      JOIN group_users gu ON gu.group_id IN (s.team_write, s.team_read) WHERE g.doc_id = $1`, [docId]);
  const rank: Record<string, number> = { reader: 1, editor: 2, owner: 3 };
  const roles = new Map<number, string>();
  for (const r of rows) {
    const role = r.side === "write" && r.role !== "reader" ? "editor" : "reader";
    if (!roles.has(r.user_id) || rank[role] > rank[roles.get(r.user_id)!]) { roles.set(r.user_id, role); }
  }
  return roles;
}

/** A grant in the shape of the grant events of Docs */
export const grantEventOf = (g: GrantRow) => ({
  document_id: g.doc_id, grant_id: g.id, source_kind: g.source_kind, source_id: g.source_id,
  organization_id: g.organization_id, external_id: g.external_id, owner_instance: g.owner_instance, role: g.role,
});

/** The people the teams of a grant hold */
export async function teamMembersOf(db: HomeDBManager, g: GrantRow): Promise<Person[]> {
  const rows: { user_id: number }[] = await db.connection.query(
    `SELECT DISTINCT gu.user_id FROM twake_sources s JOIN group_users gu ON gu.group_id IN (s.team_write, s.team_read)
      WHERE s.source_kind = $1 AND s.source_id = $2`, [g.source_kind, g.source_id]);
  return [...(await peopleByIds(db, rows.map((r) => r.user_id))).values()];
}

/**
 * The grants of a document with their members, for the share dialog: each
 * member with the role of Grist she holds through the grant.
 */
export async function grantsWithMembers(db: HomeDBManager, docId: string) {
  const grants = await grantsOf(db.connection.manager, { docId });
  return Promise.all(grants.map(async (g) => {
    const rows: { email: string, name: string, side: string }[] = await db.connection.query(
      `SELECT l.email, u.name, CASE WHEN gu.group_id = s.team_write THEN 'write' ELSE 'read' END AS side
        FROM twake_sources s JOIN group_users gu ON gu.group_id IN (s.team_write, s.team_read)
        JOIN users u ON u.id = gu.user_id JOIN logins l ON l.user_id = u.id
        WHERE s.source_kind = $1 AND s.source_id = $2 ORDER BY l.email`, [g.source_kind, g.source_id]);
    // The members of a group of an organization are shown by their number: whoever reads the accesses of a
    // document may be of another organization, and its directory is not hers to read
    const isGroup = g.source_kind === "group";
    return {
      id: g.id, source_kind: g.source_kind, name: g.name,
      role: g.role === "reader" ? "viewers" : "editors",
      member_count: rows.length,
      members: isGroup ? [] : rows.map((r) => ({
        email: r.email, name: r.name || r.email,
        role: r.side === "write" && g.role !== "reader" ? "editors" : "viewers",
      })),
    };
  }));
}

/** The members a route takes: an e-mail or an instance each, the rest optional */
export function membersParam(value: unknown): Member[] {
  if (!Array.isArray(value)) { throw new ApiError("members: a list", 400); }
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return value.filter((x) => text(x?.email) || text(x?.workplace_fqdn)).map((x) => ({
    email: text(x.email), sub: x.sub ?? null, workplace_fqdn: text(x.workplace_fqdn) || null,
    read_only: Boolean(x.read_only),
  }));
}

/**
 * The role of Grist a person holds on a document by herself: on the document,
 * its workspace or its site, or through a grant; not the one the public link
 * gives to anyone. Null without one.
 */
export async function ownRoleOf(db: HomeDBManager, docId: string, userId: number): Promise<string | null> {
  const scopeUser = await ownerIdOf(db, docId);
  if (!scopeUser) { return null; }
  const access = db.unwrapQueryResult(await db.getDocAccess({ urlId: docId, userId: scopeUser },
    { flatten: true, excludeUsersWithoutAccess: true }));
  const direct = access.users.find((u) => u.id === userId)?.access ?? null;
  const team = (await teamPeople(db, docId)).get(userId);
  const rank: Record<string, number> = { viewers: 1, editors: 2, owners: 3 };
  const fromTeam = team === "editor" ? "editors" : team === "reader" ? "viewers" : null;
  return [direct, fromTeam].filter(Boolean).sort((a, b) => rank[b!] - rank[a!])[0] ?? null;
}

/** The documents a person reaches through the teams of a grant, of any source */
export async function throughTeams(db: HomeDBManager, userId: number): Promise<string[]> {
  const rows: { doc_id: string }[] = await db.connection.query(
    `SELECT DISTINCT g.doc_id FROM twake_grants g
      JOIN twake_sources s ON s.source_kind = g.source_kind AND s.source_id = g.source_id
      JOIN group_users gu ON gu.group_id IN (s.team_write, s.team_read) WHERE gu.user_id = $1`, [userId]);
  return rows.map((r) => r.doc_id);
}

/** The documents a person sees through a shared drive that holds them: she has no pointer of her own for them (S2) */
export async function inDrive(db: HomeDBManager, userId: number): Promise<Set<string>> {
  const rows: { doc_id: string }[] = await db.connection.query(
    `SELECT DISTINCT g.doc_id FROM twake_grants g
      JOIN twake_sources s ON s.source_kind = g.source_kind AND s.source_id = g.source_id
      JOIN group_users gu ON gu.group_id IN (s.team_write, s.team_read)
      WHERE g.source_kind = 'shared_drive' AND gu.user_id = $1`, [userId]);
  return new Set(rows.map((r) => r.doc_id));
}

/** The report of a change of members on one document, in the shape of the reports of Docs */
export async function membersReport(db: HomeDBManager, docId: string, change: Change) {
  const emails = [...new Set([...change.emails, ...change.removed])];
  const ids: { id: number, email: string }[] = emails.length ? await db.connection.query(
    `SELECT u.id, l.email FROM users u JOIN logins l ON l.user_id = u.id WHERE l.email = ANY($1)`, [emails]) : [];
  const people = await peopleByIds(db, ids.map((r) => r.id));
  const roles = await teamPeople(db, docId);
  const of = (email: string) => {
    const id = ids.find((r) => r.email === email)?.id;
    return id ? { id, person: people.get(id) as Person } : null;
  };
  const changed = change.emails.flatMap((e) => {
    const found = of(e);
    return found ? [{ ...found.person, role: roles.get(found.id) ?? null }] : [];
  });
  const removed = change.removed.flatMap((e) => of(e)?.person ? [of(e)!.person] : []);
  const count = (await db.connection.query(
    `SELECT count(DISTINCT gu.user_id)::int AS n FROM twake_grants g JOIN twake_sources s
      ON s.source_kind = g.source_kind AND s.source_id = g.source_id
      JOIN group_users gu ON gu.group_id IN (s.team_write, s.team_read) WHERE g.doc_id = $1`, [docId]))[0]?.n ?? 0;
  return { document_id: docId, member_count: count, changed, removed };
}
