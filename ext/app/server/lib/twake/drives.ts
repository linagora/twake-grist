import { ApiError } from "app/common/ApiError";
import { UserAction } from "app/common/DocActions";
import { safeJsonParse } from "app/common/gutil";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { makeExceptionalDocSession } from "app/server/lib/DocSession";
import { expressWrap } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import log from "app/server/lib/log";
import { DriveState, driveStep } from "app/server/lib/twake/driveSteps";
import { bareInstance, Placement } from "app/server/lib/twake/events";
import {
  actorOf, attachDriveTeams, driveOwnerEmail, grantsOf, relinkGrants, removeDocAccesses, siteOwnerOf,
} from "app/server/lib/twake/grants";
import { installationAccount, siteOf } from "app/server/lib/twake/sites";
import {
  asOfParam, currentEmails, documentHomeOf, inTransaction, keepCreationProof, lockDocument, lockEmailChanges, ownerIdOf,
} from "app/server/lib/twake/store";

import { randomBytes } from "crypto";
import * as express from "express";
import { EntityManager } from "typeorm";

/**
 * One workspace of Grist per shared drive, made by the side service from the events of the stack: in the site of the
 * organization of the owner of the drive, or in her personal site without one. The members of the drive reach it
 * through the teams of the drive (its writers edit, its readers view), which the member events keep. A drive its owner
 * stops sharing leaves its workspace to her alone, a drive whose root goes to the trash puts its workspace in the trash
 * of Grist, a destroyed one deletes it for good.
 */

interface DriveRow {
  sharing_id: string;
  workspace_id: number | null;
  owner_instance: string | null;
  root_id: string | null;
  owner_email: string | null;
  of_organization: boolean | null;
  state: DriveState;
  at: Date;
}

/**
 * As the stack tests it (`IsOrganizationInstance`): the slug of an organization instance is the id of the organization.
 * shortcut: stands in for `org_drive`, which only the state of a drive carries; to remove once `drive.created` has it.
 */
const isOrganizationInstance = (instance: string, organizationId: string) =>
  instance.includes(".") && instance.split(".")[0] === organizationId;

function orgDriveParam(value: unknown): boolean | undefined {
  if (value !== undefined && typeof value !== "boolean") { throw new ApiError("org_drive is a boolean", 400); }
  return value;
}

/** The kind the stack gives in the state of a drive wins over the recorded one, at any date: it never changes */
async function recordStackKind(m: EntityManager, known: DriveRow | null, orgDrive: boolean | undefined) {
  if (!known || orgDrive === undefined) { return; }
  await m.query(`UPDATE twake_drives SET of_organization = $2 WHERE sharing_id = $1`, [known.sharing_id, orgDrive]);
  known.of_organization = orgDrive;
}

/**
 * One writer per drive: two deliveries of its creation must not make two workspaces. `atCurrentEmail` also holds the
 * changes of e-mail off before the drive is read, since its owner_email moves with them.
 */
async function lockedDrive(m: EntityManager, sharingId: string, atCurrentEmail = false): Promise<DriveRow | null> {
  await m.query("SET LOCAL lock_timeout = '10s'");
  await m.query("SELECT pg_advisory_xact_lock(hashtext('twake_drives:' || $1))", [sharingId]);
  if (atCurrentEmail) { await lockEmailChanges(m, true); }
  return (await m.query(`SELECT * FROM twake_drives WHERE sharing_id = $1`, [sharingId]))[0] ?? null;
}

async function saveDrive(m: EntityManager, row: DriveRow) {
  await m.query(`INSERT INTO twake_drives
      (sharing_id, workspace_id, owner_instance, root_id, owner_email, of_organization, state, at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (sharing_id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id,
      owner_instance = EXCLUDED.owner_instance, root_id = EXCLUDED.root_id, owner_email = EXCLUDED.owner_email,
      of_organization = EXCLUDED.of_organization, state = EXCLUDED.state, at = EXCLUDED.at`,
  [row.sharing_id, row.workspace_id, row.owner_instance, row.root_id, row.owner_email, row.of_organization, row.state,
    row.at]);
}

/**
 * Grist lists a workspace of a personal site to its direct users only, not through teams: there, the members of a drive
 * are also direct users of its workspace, or all taken off it when `on` is false. The owner of the site keeps her role.
 * This is for the listing only: when Grist refuses a direct user, the rest goes on.
 */
async function shareWithMembers(db: HomeDBManager, m: EntityManager, sharingId: string, workspaceId: number,
                                on: boolean) {
  const ownerId = (await siteOwnerOf(db, workspaceId))?.owner_id;
  if (!ownerId) { return; }
  // The owner by account, not by address: Grist refuses her own access under any of hers
  const rows: { email: string, read_only: boolean, removed: boolean }[] = await m.query(
    `SELECT email, read_only, removed FROM twake_source_members WHERE source_kind = 'shared_drive' AND source_id = $1
       AND email NOT IN (SELECT email FROM logins WHERE user_id = $2)`, [sharingId, ownerId]);
  const users = rows.map((r): [string, "viewers" | "editors" | null] =>
    [r.email, !on || r.removed ? null : r.read_only ? "viewers" : "editors"]);
  const change = async (some: typeof users) => {
    if (!some.length) { return; }
    db.unwrapQueryResult(await db.updateWorkspacePermissions({ userId: ownerId }, workspaceId,
      { users: Object.fromEntries(some) }));
  };
  // Removals apart: Grist refuses a whole call, and a refused addition must not keep a removal from being made
  await change(users.filter(([, role]) => !role));
  const kept = users.filter(([, role]) => role);
  try {
    await change(kept);
  } catch (err) {
    if ((err as ApiError).status !== 403) { throw err; }
    // One by one, so that the role of who is already a direct user still changes
    for (const one of kept) {
      await change([one]).catch((e: ApiError) => {
        if (e.status !== 403) { throw e; }
        log.warn(`twake: drive ${sharingId}: a member is not listed on workspace ${workspaceId}: ${e.message}`);
      });
    }
  }
}

/**
 * Brings the direct users of the workspace of a live drive in step with its members. After what writes the members is
 * committed: Grist writes the accesses on a connection of its own.
 */
export async function syncDriveWorkspace(db: HomeDBManager, sharingId: string) {
  await inTransaction(db, async (m) => {
    const drive = await lockedDrive(m, sharingId);
    if (drive?.state !== "live" || !drive.workspace_id) { return; }
    await shareWithMembers(db, m, sharingId, drive.workspace_id, true);
  });
}

/**
 * The workspace of a drive no longer shared stays with the owner of the drive alone: the teams of the drive leave it,
 * in a team site she gets it as an owner by her own e-mail, as she owns it in her personal site, and the others lose
 * their own access to its documents. The drive of an organization has no owner: everyone loses them. In a team site,
 * any other drive names its owner by owner_email or by its instance.
 */
async function keepForOwner(db: HomeDBManager, m: EntityManager, drive: DriveRow, workspaceId: number) {
  if (drive.of_organization) {
    // Read in the home database, which Grist keeps in step with the shares of each document; unpublished by `closeForms`,
    // which reads the document itself. As text: Postgres reads no field of a json value holding a \u0000
    await m.query(`INSERT INTO twake_forms_to_close (sharing_id, doc_id) SELECT DISTINCT $1::varchar, s.doc_id FROM shares s
        JOIN docs d ON d.id = s.doc_id WHERE d.workspace_id = $2 AND d.trunk_id IS NULL
        AND s.options::text ~ '"publish"\\s*:\\s*true' ON CONFLICT DO NOTHING`, [drive.sharing_id, workspaceId]);
  }
  await attachDriveTeams(m, workspaceId, drive.sharing_id, false);
  await shareWithMembers(db, m, drive.sharing_id, workspaceId, false);
  const site = await siteOwnerOf(db, workspaceId);
  if (site && site.owner_id === null && drive.owner_email) {
    // Of an organization, the one recorded before its kind was known loses it
    db.unwrapQueryResult(await db.updateWorkspacePermissions({ userId: (await installationAccount(db)).id }, workspaceId,
      { users: { [drive.owner_email]: drive.of_organization ? null : "owners" } }));
  }
  const ownerEmail = drive.of_organization ? null : await driveOwnerEmail(db, drive);
  await removeDocAccesses(db, m, workspaceId, ownerEmail, null, Boolean(drive.of_organization));
}

/** The site where the workspace of a new drive goes, and who makes it; null when the organization has no site yet */
async function siteOfDrive(db: HomeDBManager, organizationId: string | null, ownerEmail: string | null) {
  if (organizationId) {
    const site = await siteOf(db, organizationId);
    return site ? { orgId: site.org_id, userId: (await installationAccount(db)).id } : null;
  }
  if (!ownerEmail) { throw new ApiError("organization_id or owner_email is required", 400); }
  const owner = await db.getUserByLogin(ownerEmail);
  if (!owner.personalOrg) { throw new ApiError("the owner of the drive has no personal site", 409); }
  return { orgId: owner.personalOrg.id, userId: owner.id };
}

/**
 * The workspace a root shared again keeps: the one of an earlier drive of the same root and owner that is not destroyed
 * (restored from the trash, then shared again). Its old drive becomes a tombstone, so that a late event about it leaves
 * the workspace to the new drive. An old drive not revoked yet stopped all the same, its removal still to come: the
 * workspace first goes back to its owner alone, as that removal would have done. Gives the workspace and the old drive.
 */
async function takeWorkspaceOfRoot(db: HomeDBManager, m: EntityManager, instance: string, rootId: string,
                                   sharingId: string, name: string): Promise<{ id: number, from: string } | null> {
  const rows: (DriveRow & { workspace_id: number })[] = await m.query(
    `SELECT * FROM twake_drives WHERE owner_instance = $1 AND root_id = $2 AND sharing_id <> $3
      AND state <> 'destroyed' AND workspace_id IS NOT NULL ORDER BY at DESC LIMIT 1`, [instance, rootId, sharingId]);
  const old = rows[0];
  const actor = old ? await actorOf(db, old.workspace_id) : null;
  if (!old || !actor) { return null; }
  db.unwrapQueryResult(await db.undeleteWorkspace({ userId: actor }, old.workspace_id));
  db.unwrapQueryResult(await db.updateWorkspace({ userId: actor }, old.workspace_id, { name }));
  if (old.state !== "revoked") { await keepForOwner(db, m, old, old.workspace_id); }
  await m.query(`UPDATE twake_drives SET workspace_id = NULL, state = 'removed' WHERE sharing_id = $1`, [old.sharing_id]);
  return { id: old.workspace_id, from: old.sharing_id };
}

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** A drive is only changed for the instance that owns it, as recorded at its first event */
function requireOwner(known: DriveRow | null, instance: string) {
  if (known?.owner_instance && known.owner_instance !== instance) {
    throw new ApiError("the drive belongs to another instance", 409);
  }
}

/** Unpublishes every form of a document, as Unpublish does it in Grist: a person who edits it may publish it again */
async function unpublishForms(gristServer: GristServer, docId: string) {
  const session = makeExceptionalDocSession("system");
  const docs = gristServer.getDocManager();
  const opened = docs.getActiveDoc(docId);
  const doc = await docs.fetchDoc(session, docId);
  try {
    const meta = await doc.fetchMetaTables(session);
    const unpublished = (tableId: "_grist_Views_section" | "_grist_Shares", colId: string): UserAction[] => {
      const [, , ids, values] = meta[tableId];
      return ids.flatMap((id, i) => {
        const options = safeJsonParse(String(values[colId][i] ?? ""), {});
        return options?.publish ?
          [["UpdateRecord", tableId, id, { [colId]: JSON.stringify({ ...options, publish: false }) }]] : [];
      });
    };
    const actions = [...unpublished("_grist_Views_section", "shareOptions"), ...unpublished("_grist_Shares", "options")];
    if (actions.length) { await doc.applyUserActions(session, actions); }
  } finally {
    // Else it stays loaded for its idle delay, and a drive of many documents fills the memory. Checked and muted in one
    // tick: someone who opens it from now waits for the shutdown and loads it again, as after that delay.
    if (!opened && doc.docClients.clientCount() === 0) { await doc.shutdown(); }
  }
}

/**
 * The forms of the documents an event ended a drive for, once that end is committed: one document open at a time, and
 * no transaction held while it opens. False while one is left: the replay of the event does only what is left.
 */
export async function closeForms(gristServer: GristServer, event: string): Promise<boolean> {
  const db = gristServer.getHomeDBManager();
  const due: { doc_id: string, present: boolean }[] = await db.connection.query(
    `SELECT f.doc_id, x.id IS NOT NULL AS present FROM twake_forms_to_close f LEFT JOIN docs x ON x.id = f.doc_id
      WHERE f.sharing_id = $1`, [event]);
  let closed = true;
  for (const { doc_id: docId, present } of due) {
    try {
      // A document deleted since has no form left, and opening it would make it again
      if (present) { await unpublishForms(gristServer, docId); }
      await db.connection.query(`DELETE FROM twake_forms_to_close WHERE sharing_id = $1 AND doc_id = $2`, [event, docId]);
    } catch (err) {
      closed = false;
      log.warn(`twake: drive ${event}: the forms of ${docId} are still published: ${(err as Error).message}`);
    }
  }
  return closed;
}

export function addDriveEndpoints(gristServer: GristServer, app: express.Express, admin: express.RequestHandler[]) {
  const db = () => gristServer.getHomeDBManager();
  // The end of a drive is kept whatever its forms do: a form left published makes an error, for the event to come again
  const answer = async (res: express.Response, sharingId: string, status: number, body: unknown) =>
    await closeForms(gristServer, sharingId) ? res.status(status).json(body) :
      res.status(503).json({ reason: "forms_pending" });

  // The workspace of a drive, made, or renamed by a newer state of the drive; nothing for a drive removed
  app.put("/twake-service/drives/:sharingId/", ...admin, expressWrap(async (req, res) => {
    const sharingId = req.params.sharingId;
    const at = asOfParam(req.body?.at);
    const instance = bareInstance(text(req.body?.instance));
    const rootId = text(req.body?.root_id);
    if (!instance || !rootId) { throw new ApiError("instance and root_id are required", 400); }
    const name = text(req.body?.name) || sharingId;
    const orgDrive = orgDriveParam(req.body?.org_drive);
    let ended: string | null = null;
    const result = await inTransaction(db(), async (m) => {
      const recorded = await lockedDrive(m, sharingId, true);
      // The stack may still name the owner by an e-mail she left
      const told = text(req.body?.owner_email);
      const current = told && (await currentEmails(m, [told.toLowerCase()])).get(told.toLowerCase())!;
      const ownerEmail = !told ? null : current === told.toLowerCase() ? told : current;
      // A tombstone left by another instance, before any workspace, does not stop the drive of its owner
      const known = recorded && !recorded.workspace_id && recorded.owner_instance !== instance ? null : recorded;
      requireOwner(known, instance);
      await recordStackKind(m, known, orgDrive);
      const step = driveStep(known, { kind: "ensure", at });
      let workspaceId = known?.workspace_id ?? null;
      // Its creation may come after a later state of it: the date only moves back, and none stays none
      await m.query(`UPDATE twake_drives SET made_at = $2 WHERE sharing_id = $1 AND made_at > $2`, [sharingId, at]);
      // A root goes to one drive after another: a drive told after a newer one on its root is over
      if (step.action === "make" && (await m.query(`SELECT 1 FROM twake_drives
          WHERE owner_instance = $1 AND root_id = $2 AND sharing_id <> $3 AND made_at >= $4`,
      [instance, rootId, sharingId, at])).length) {
        await saveDrive(m, { sharing_id: sharingId, workspace_id: null, owner_instance: instance, root_id: rootId,
          owner_email: ownerEmail, state: "removed", at,
          of_organization: orgDrive ?? isOrganizationInstance(instance, text(req.body?.organization_id)) });
        return { state: "removed" as const, workspace_id: null, created: false };
      }
      if (step.action === "make") {
        const site = await siteOfDrive(db(), text(req.body?.organization_id) || null, ownerEmail);
        if (!site) { return null; }
        // Made on another connection of the pool, committed before the teams are posed in its groups
        const taken = await takeWorkspaceOfRoot(db(), m, instance, rootId, sharingId, name);
        ended = taken?.from ?? null;
        workspaceId = taken?.id ??
          db().unwrapQueryResult(await db().addWorkspace({ userId: site.userId }, site.orgId, { name })).id;
      } else if (step.action === "rename" && workspaceId) {
        const actor = await actorOf(db(), workspaceId);
        if (actor) { db().unwrapQueryResult(await db().updateWorkspace({ userId: actor }, workspaceId, { name })); }
      }
      if (!step.action) { return { state: step.state, workspace_id: workspaceId, created: false }; }
      if (workspaceId) { await attachDriveTeams(m, workspaceId, sharingId); }
      // Recorded when the drive is made, the word of the stack first
      const ofOrganization = step.action === "make" ?
        orgDrive ?? isOrganizationInstance(instance, text(req.body?.organization_id)) : known?.of_organization ?? null;
      await saveDrive(m, { sharing_id: sharingId, workspace_id: workspaceId, owner_instance: instance, root_id: rootId,
        owner_email: ownerEmail || known?.owner_email || null, of_organization: ofOrganization,
        state: step.state, at });
      if (step.action === "make") {
        await m.query(`UPDATE twake_drives SET made_at = $2 WHERE sharing_id = $1`, [sharingId, at]);
      }
      return { state: step.state, workspace_id: workspaceId, created: step.action === "make" };
    });
    if (!result) { return res.status(404).json({ reason: "no_site" }); }
    const { created, ...body } = result;
    if (body.state === "live" && body.workspace_id) {
      await syncDriveWorkspace(db(), sharingId);
      await adoptPendingDocs(db(), sharingId);
    }
    // The new drive does not wait on the forms of the old one: what is left is done by the next end the old one is told
    if (ended) {
      await closeForms(gristServer, ended).catch((e) => log.warn(`twake: drive ${ended}: forms left: ${e.message}`));
    }
    res.status(created ? 201 : 200).json(body);
  }));

  app.get("/twake-service/drives/:sharingId/", ...admin, expressWrap(async (req, res) => {
    const rows: DriveRow[] = await db().connection.query(`SELECT * FROM twake_drives WHERE sharing_id = $1`,
      [req.params.sharingId]);
    if (!rows.length) { return res.status(404).json({ reason: "no_drive" }); }
    const { sharing_id, workspace_id, state } = rows[0];
    res.json({ sharing_id, workspace_id, state });
  }));

  /**
   * The drive stops being active. `reason: revoked` (or none), its owner stopped sharing it and keeps its folder: she
   * keeps the workspace, its members lose it. `reason: trashed`, its folder went to the trash of Drive: the workspace
   * goes to the trash of Grist. `permanent`, it is destroyed, and the workspace is deleted for good with its documents.
   * A drive never seen keeps a tombstone, so that its creation delivered after makes nothing.
   */
  app.post("/twake-service/drives/:sharingId/remove", ...admin, expressWrap(async (req, res) => {
    const sharingId = req.params.sharingId;
    const at = asOfParam(req.body?.at);
    const kind = req.body?.permanent === true ? "destroy" : req.body?.reason === "trashed" ? "remove" : "revoke";
    const instance = bareInstance(text(req.body?.instance));
    if (!instance) { throw new ApiError("instance is required", 400); }
    const orgDrive = orgDriveParam(req.body?.org_drive);
    const state = await inTransaction(db(), async (m) => {
      const known = await lockedDrive(m, sharingId, true);
      requireOwner(known, instance);
      await recordStackKind(m, known, orgDrive);
      const step = driveStep(known, { kind, at });
      const workspaceId = known?.workspace_id ?? null;
      // Grist purges its trash after 30 days: a workspace already gone has nothing left to do
      const actor = workspaceId ? await actorOf(db(), workspaceId) : null;
      if (step.action === "keep" && actor) {
        await keepForOwner(db(), m, known!, workspaceId!);
      } else if (step.action === "trash" && actor) {
        // Nobody owns the drive of an organization: whoever made a document must not reach it from the trash
        if (known!.of_organization) {
          await keepForOwner(db(), m, known!, workspaceId!);
        } else {
          await shareWithMembers(db(), m, sharingId, workspaceId!, false);
        }
        db().unwrapQueryResult(await db().softDeleteWorkspace({ userId: actor }, workspaceId!));
      } else if (step.action === "delete" && actor) {
        const held: { id: string, source_id: string }[] = await m.query(
          `SELECT x.id, g.source_id FROM docs x JOIN twake_grants g ON g.doc_id = x.id AND g.source_kind = 'shared_drive'
            WHERE x.workspace_id = $1 AND g.source_id <> $2`, [workspaceId, sharingId]);
        for (const doc of held) {
          log.warn(`twake: ${doc.id} is deleted with drive ${sharingId}, while drive ${doc.source_id} holds it`);
        }
        await (await gristServer.getDoomTool()).deleteWorkspace(workspaceId!);
      } else if (!step.action && actor && known!.of_organization && known!.state !== "live") {
        // Its kind may only be known after its end: taking off again gives nothing
        await keepForOwner(db(), m, known!, workspaceId!);
      }
      if (step.action || !known) {
        await saveDrive(m, { sharing_id: sharingId, workspace_id: workspaceId, owner_instance: known?.owner_instance ?? instance,
          root_id: known?.root_id ?? null, owner_email: known?.owner_email ?? null,
          of_organization: known?.of_organization ?? null, state: step.state, at });
      }
      return step.state;
    });
    await answer(res, sharingId, 200, { state });
  }));

  /** The drive is renamed: its workspace takes the new name, if newer than what Grist knows of the drive */
  app.post("/twake-service/drives/:sharingId/rename", ...admin, expressWrap(async (req, res) => {
    const sharingId = req.params.sharingId;
    const at = asOfParam(req.body?.at);
    const instance = bareInstance(text(req.body?.instance));
    const name = text(req.body?.name);
    if (!instance || !name) { throw new ApiError("instance and name are required", 400); }
    const result = await inTransaction(db(), async (m) => {
      const known = await lockedDrive(m, sharingId);
      if (!known) { return { status: 404, body: { reason: "no_drive" } }; }
      requireOwner(known, instance);
      const step = driveStep(known, { kind: "rename", at });
      const actor = step.action === "rename" && known.workspace_id ? await actorOf(db(), known.workspace_id) : null;
      if (actor) {
        db().unwrapQueryResult(await db().updateWorkspace({ userId: actor }, known.workspace_id!, { name }));
        await saveDrive(m, { ...known, at });
      }
      return { status: 200, body: { state: step.state } };
    });
    res.status(result.status).json(result.body);
  }));

  /**
   * The root of a removed drive comes back from the trash of Drive: its workspace comes back out of the trash of Grist,
   * for its owner alone. The drive stays revoked, so no member comes back with it. A workspace Grist already purged
   * cannot come back. On a drive still live the removal has not come yet: its owner keeps the workspace at once, as the
   * removal is older and will change nothing.
   */
  app.post("/twake-service/drives/:sharingId/restore", ...admin, expressWrap(async (req, res) => {
    const sharingId = req.params.sharingId;
    const at = asOfParam(req.body?.at);
    const instance = bareInstance(text(req.body?.instance));
    if (!instance) { throw new ApiError("instance is required", 400); }
    const result = await inTransaction(db(), async (m) => {
      const known = await lockedDrive(m, sharingId);
      if (!known) { return { status: 404, body: { reason: "no_drive" } }; }
      requireOwner(known, instance);
      if (known.state === "destroyed") { return { status: 409, body: { reason: "destroyed" } }; }
      const step = driveStep(known, { kind: "restore", at });
      if (step.action === "restore") {
        const actor = known.workspace_id ? await actorOf(db(), known.workspace_id) : null;
        if (!actor) { return { status: 410, body: { reason: "purged" } }; }
        db().unwrapQueryResult(await db().undeleteWorkspace({ userId: actor }, known.workspace_id!));
        await keepForOwner(db(), m, known, known.workspace_id!);
        await saveDrive(m, { ...known, state: step.state, at });
      } else if (step.action === "keep") {
        if (known.workspace_id && await actorOf(db(), known.workspace_id)) {
          await keepForOwner(db(), m, known, known.workspace_id);
        }
        await saveDrive(m, { ...known, state: step.state, at });
      } else if (step.action === "touch") {
        await saveDrive(m, { ...known, at });
      }
      return { status: 200, body: { state: step.state } };
    });
    await answer(res, sharingId, result.status, result.body);
  }));
}

/**
 * The live workspace of the drive a folder of Drive lies in, for a creation from that folder: the drive Drive names,
 * or the drive whose root is that folder, owned by the instance the pointer goes to.
 */
export async function driveWorkspaceOf(db: HomeDBManager, placement: Placement, driveId: string): Promise<number | null> {
  const rows: { workspace_id: number }[] = await db.connection.query(
    `SELECT d.workspace_id FROM twake_drives d JOIN workspaces w ON w.id = d.workspace_id
      WHERE d.state = 'live' AND w.removed_at IS NULL AND d.owner_instance = $1 AND (d.sharing_id = $2 OR d.root_id = $3)`,
    [placement.instance, driveId, placement.dir_id]);
  return rows[0]?.workspace_id ?? null;
}

/**
 * A document created from a folder of a shared drive whose drive Grist could not tell at its creation goes to the
 * workspace of the drive, moved by its creator, who writes to the drive. A move Grist refuses (her membership not known
 * yet) leaves it where it is: the grant of the drive gives it to the members all the same. The caller holds the lock of
 * the document; the lock of the drive keeps a revocation from sweeping the workspace before the document is in it.
 * shortcut: a creator who no longer writes to the drive leaves it pending, though another owner could move it.
 * `byActor` moves it as the actor of that workspace instead, for a document its creator can no longer move.
 */
export async function moveIntoDrive(
  db: HomeDBManager, m: EntityManager, docId: string, sharingId: string, byActor = false,
): Promise<boolean> {
  await lockedDrive(m, sharingId);
  const rows: { workspace_id: number, doc_ws: number, created_by: number }[] = await m.query(
    `SELECT d.workspace_id, x.workspace_id AS doc_ws, x.created_by
       FROM twake_drives d JOIN workspaces w ON w.id = d.workspace_id JOIN docs x ON x.id = $2
      WHERE d.sharing_id = $1 AND d.state = 'live' AND w.removed_at IS NULL`, [sharingId, docId]);
  const row = rows[0];
  if (!row || row.workspace_id === row.doc_ws) { return false; }
  try {
    const userId = byActor ? (await actorOf(db, row.workspace_id))! : row.created_by;
    db.unwrapQueryResult(await db.moveDoc({ urlId: docId, userId }, row.workspace_id));
    return true;
  } catch (err) {
    log.warn(`twake: ${docId} not moved to the workspace of drive ${sharingId}: ${(err as Error).message}`);
    return false;
  }
}

async function isLeftBehind(m: EntityManager, docId: string): Promise<boolean> {
  const rows = await m.query(`SELECT 1 FROM docs x JOIN twake_drives d ON d.workspace_id = x.workspace_id
    WHERE x.id = $1 AND NOT EXISTS (SELECT 1 FROM twake_grants g
      WHERE g.doc_id = x.id AND g.source_kind = 'shared_drive' AND g.source_id = d.sharing_id)`, [docId]);
  return rows.length > 0;
}

/**
 * The documents created from a drive before it had its workspace, and those left behind by a move to it, enter it. Each state of the drive takes a batch, the
 * least recently tried first, so that one Grist refuses does not hold the others back. Their addresses stay: the open
 * route of a pointer finds a document wherever it is.
 * shortcut: 20 documents per state of a drive; a larger backlog waits for the next ones (the night pass sends one).
 */
async function adoptPendingDocs(db: HomeDBManager, sharingId: string) {
  const pending: { doc_id: string }[] = await db.connection.query(
    `SELECT doc_id FROM twake_grants WHERE source_kind = 'shared_drive' AND source_id = $1
      AND move_pending_at IS NOT NULL ORDER BY move_pending_at LIMIT 20`, [sharingId]);
  for (const { doc_id: docId } of pending) {
    await inTransaction(db, async (m) => {
      await lockDocument(m, docId);
      // Read again: a move out committed since the list was taken has removed the grant
      const [grant] = await grantsOf(m, { docId, kind: "shared_drive", id: sharingId });
      if (!grant?.move_pending_at) { return; }
      // In the workspace of a drive whose grant it lost, it was left behind there: its creator cannot move it
      if (!await moveIntoDrive(db, m, docId, sharingId) && await isLeftBehind(m, docId)) {
        await moveIntoDrive(db, m, docId, sharingId, true);
      }
      // Also when it was already there: a move whose transaction failed left the teams of its grants off
      await relinkGrants(m, docId);
      await settlePendingMove(m, docId, sharingId);
    });
  }
}

/** The move to the workspace of a drive is done once the document is there, whoever moved it; else it stays due */
export async function settlePendingMove(m: EntityManager, docId: string, sharingId: string) {
  await m.query(
    `UPDATE twake_grants g SET move_pending_at = CASE WHEN EXISTS (SELECT 1 FROM docs x
        JOIN twake_drives d ON d.workspace_id = x.workspace_id WHERE x.id = g.doc_id AND d.sharing_id = g.source_id)
      THEN NULL ELSE now() END
      WHERE g.doc_id = $1 AND g.source_kind = 'shared_drive' AND g.source_id = $2`, [docId, sharingId]);
}

/**
 * Takes a document out of the workspace of a drive it is not in: moved out of the drive, or its pointer landed
 * elsewhere than the drive it was asked from. It goes to the personal site of its creator, moved by her. A move Grist
 * refuses (she lost the document, or has no site) takes it to the workspace of the drive it `arrived` in; without one
 * it stays there, inheriting nothing from the workspace: it belongs to its direct owners, and Grist makes the one who
 * cuts it one of them, the owner of the workspace when it had none. True when it stays there while it `arrived` in a
 * drive: its move to that drive is then due.
 * shortcut: Grist may never let that drive take it, as one in another site.
 */
export async function leaveDriveWorkspace(
  db: HomeDBManager, m: EntityManager, docId: string, left: (sharingId: string) => boolean, arrived?: string,
): Promise<boolean> {
  const rows: { sharing_id: string, created_by: number, workspace_id: number }[] = await db.connection.query(
    `SELECT d.sharing_id, x.created_by, x.workspace_id
       FROM docs x JOIN twake_drives d ON d.workspace_id = x.workspace_id WHERE x.id = $1`, [docId]);
  const row = rows[0];
  if (!row || !left(row.sharing_id)) { return false; }
  let stays = false;
  try {
    const home = await documentHomeOf(db, row.created_by);
    db.unwrapQueryResult(await db.moveDoc({ urlId: docId, userId: row.created_by }, home));
  } catch (err) {
    log.warn(`twake: ${docId} left drive ${row.sharing_id}, its creator cannot have it back: ${(err as Error).message}`);
    if (!arrived || !await moveIntoDrive(db, m, docId, arrived, true)) {
      // Who cuts it stays its owner: in an organization the account of the installation, which moves it when that move
      // is due. On a document already cut, that account may hold nothing
      const actorId = arrived && (await siteOwnerOf(db, row.workspace_id))?.owner_id === null ?
        await actorOf(db, row.workspace_id) : null;
      const held = actorId && await db.getDoc({ urlId: docId, userId: actorId, showAll: true })
        .then((d) => d.access === "owners", () => false);
      const ownerId = held ? actorId : await ownerIdOf(db, docId);
      db.unwrapQueryResult(await db.updateDocPermissions({ urlId: docId, userId: ownerId! },
        { maxInheritedRole: null }));
      stays = Boolean(arrived);
    }
  }
  await relinkGrants(m, docId);
  return stays;
}

/** Where the pointer of a document made in the workspace of a drive goes: the root of the drive, with a creation proof */
export async function drivePlacementOf(db: HomeDBManager, docId: string): Promise<Placement | null> {
  const rows: { owner_instance: string | null, root_id: string | null }[] = await db.connection.query(
    `SELECT d.owner_instance, d.root_id FROM docs x JOIN twake_drives d ON d.workspace_id = x.workspace_id
      WHERE x.id = $1 AND d.state = 'live'`, [docId]);
  const row = rows[0];
  if (!row?.owner_instance || !row.root_id) { return null; }
  const proof = randomBytes(32).toString("base64url");
  await keepCreationProof(db, docId, proof);
  return { instance: row.owner_instance, dir_id: row.root_id, proof };
}
