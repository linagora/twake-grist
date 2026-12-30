import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { QueryResult } from "app/gen-server/lib/homedb/Interfaces";
import { expressWrap } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import { copyDocument } from "app/server/lib/twake/copies";
import { leaveDriveWorkspace, moveIntoDrive, settlePendingMove, syncDriveWorkspace } from "app/server/lib/twake/drives";
import { EVENT_TYPES, EventType, makeEvent } from "app/server/lib/twake/events";
import {
  Change, changeMembers, grantById, grantEventOf, grantOf, GrantRow, grantsOf, grantsToReport, inDrive, keepReported,
  listOf, membersParam, membersReport, ownRoleOf, poseGrant, relinkGrants, removeGrant, teamMembersOf, teamPeople,
  throughTeams, writeMembers,
} from "app/server/lib/twake/grants";
import { Publisher } from "app/server/lib/twake/publisher";
import { roleOf } from "app/server/lib/twake/roles";
import {
  allPeople, asOfParam, authorIdOf, GestureField, inTransaction, isCopyKeyOf, isNotStale, keepDate, lockDocument, ownerIdOf,
  peopleByIds, Person, useCreationProof, userIdOf,
} from "app/server/lib/twake/store";

import { randomUUID } from "crypto";
import * as express from "express";

/**
 * The admin routes of the side service, in the contract of the app twake of
 * Docs: the side service reads both alike. A document of Grist has no
 * sub-pages, so the tree of a document is the document alone.
 */

const MAX_PEOPLE = 200;

interface EntryPoint {
  id: string;
  title: string;
  role: string;
  deleted: boolean;
  in_drive: boolean;
}

/**
 * The workspaces a person reaches: in the merged site (her personal site and those of the people who share with
 * her), and in each team site she belongs to, which the merged site leaves out.
 */
async function workspacesOf(db: HomeDBManager, userId: number) {
  const workspaces = db.unwrapQueryResult(await db.getOrgWorkspaces({ userId, showAll: true }, 0));
  const orgs = db.unwrapQueryResult(await db.getOrgs({ userId }));
  for (const org of orgs.filter((o) => !o.owner)) {
    const result = await db.getOrgWorkspaces({ userId, showAll: true }, org.id);
    // A member of a site with nothing shared with her reaches no workspace of it
    if (result.status === 200) { workspaces.push(...result.data!); }
  }
  return workspaces;
}

/** The documents a person reaches, in her personal site, in her team sites, and in the sites of others. */
async function entryPointsOf(db: HomeDBManager, userId: number): Promise<EntryPoint[]> {
  const workspaces = await workspacesOf(db, userId);
  const throughDrive = await inDrive(db, userId);
  const found = new Map<string, EntryPoint>();
  for (const ws of workspaces) {
    if (ws.isSupportWorkspace) { continue; }
    for (const doc of ws.docs ?? []) {
      const role = roleOf(doc.access);
      if (!role || doc.trunkId) { continue; }
      found.set(doc.id, {
        id: doc.id, title: doc.name, role, deleted: Boolean(doc.removedAt || ws.removedAt),
        in_drive: throughDrive.has(doc.id),
      });
    }
  }
  // Grist lists the personal site of someone else only to its guests: a person who reaches a document through a
  // team alone is not one. Those documents are read one by one, with her rights
  for (const docId of await throughTeams(db, userId)) {
    if (found.has(docId)) { continue; }
    try {
      const doc = await db.getDoc({ urlId: docId, userId, showAll: true });
      const role = roleOf(doc.access);
      if (!role) { continue; }
      found.set(doc.id, {
        id: doc.id, title: doc.name, role, deleted: Boolean(doc.removedAt || doc.workspace?.removedAt),
        in_drive: throughDrive.has(doc.id),
      });
    } catch {
      // No access after all (a team taken back meanwhile): not an entry point
    }
  }
  return [...found.values()];
}

const noDocument = (res: express.Response) => res.status(404).json({ reason: "no_document" });

const GESTURES: Record<string, { field: GestureField, event: EventType }> = {
  title: { field: "title_at", event: EVENT_TYPES.documentUpdated },
  trash: { field: "trash_at", event: EVENT_TYPES.documentTrashed },
  restore: { field: "trash_at", event: EVENT_TYPES.documentRestored },
};

export function addAdminEndpoints(gristServer: GristServer, app: express.Express, admin: express.RequestHandler[],
  db: () => HomeDBManager, publisher: Publisher) {

  /**
   * The entry points of up to 200 people named by sub or e-mail (`people`), or
   * by their instance (`instances`, the owner of an instance), keyed as asked.
   * With `within`, only that document, and `others` lists it when it is not one.
   */
  app.post("/twake-service/entry-points/", ...admin, expressWrap(async (req, res) => {
    const list = (v: unknown) => v === undefined ? [] : v;
    const people: unknown = list(req.body?.people);
    const instances: unknown = list(req.body?.instances);
    const within: unknown = req.body?.within;
    const valid = (l: unknown): l is string[] => Array.isArray(l) && l.every((p) => typeof p === "string");
    if (!valid(people) || !valid(instances) || people.length + instances.length > MAX_PEOPLE ||
      (within !== undefined && typeof within !== "string")) {
      throw new ApiError(`people and instances: up to ${MAX_PEOPLE} subs, e-mails or instances`, 400);
    }
    const results: Record<string, unknown> = {};
    const add = async (key: string, userId: number | null) => {
      const person = userId ? (await peopleByIds(db(), [userId])).get(userId) : null;
      let entryPoints = userId ? await entryPointsOf(db(), userId) : [];
      let others: string[] = [];
      if (typeof within === "string") {
        entryPoints = entryPoints.filter((e) => e.id === within);
        others = entryPoints.length ? [] : [within];
      }
      results[key] = { workplace_fqdn: person?.workplace_fqdn ?? null, entry_points: entryPoints, others };
    };
    for (const key of people) { await add(key, await userIdOf(db(), key)); }
    for (const instance of instances) { await add(instance, await authorIdOf(db(), instance)); }
    res.json({ results });
  }));

  // A document, its owners and the people who have it, with their sub and instance
  app.get("/twake-service/documents/:docId/", ...admin, expressWrap(async (req, res) => {
    const docId = req.params.docId;
    const ownerId = await ownerIdOf(db(), docId);
    if (!ownerId) { return noDocument(res); }
    const scope = { urlId: docId, userId: ownerId, showAll: true };
    const doc = await db().getDoc(scope);
    const access = db().unwrapQueryResult(
      await db().getDocAccess(scope, { flatten: true, excludeUsersWithoutAccess: true }));
    // Grist lists the people with a role of their own; those who have it through a team are read apart
    const teams = await teamPeople(db(), docId);
    const roles = new Map<number, string>();
    const rank: Record<string, number> = { reader: 1, editor: 2, owner: 3 };
    for (const u of access.users) { const r = roleOf(u.access); if (r) { roles.set(u.id, r); } }
    for (const [id, r] of teams) { if (!roles.has(id) || rank[r] > rank[roles.get(id)!]) { roles.set(id, r); } }
    const people = await peopleByIds(db(), [...roles.keys()]);
    const accessors: (Person & { role: string, managed?: boolean })[] = [...roles].flatMap(([id, role]) => {
      const person = people.get(id);
      return person ? [{ ...person, role, ...(teams.has(id) && !access.users.some((u) => u.id === id && u.access)
        ? { managed: true } : {}) }] : [];
    });
    const grants = (await grantsOf(db().connection.manager, { docId })).map(grantOf);
    res.json({
      id: doc.id,
      title: doc.name,
      parent_id: null,
      root_id: doc.id,
      deleted: Boolean(doc.removedAt || doc.workspace?.removedAt),
      owners: accessors.filter((a) => a.role === "owner"),
      accessors,
      tree_accessors: accessors,
      grants,
    });
  }));

  const publishGrant = (type: EventType, g: GrantRow, members?: Person[]) => publisher.publish(makeEvent(type,
    { ...grantEventOf(g), ...(members ? { members } : {}) } as any, { id: randomUUID(), now: new Date() }));

  /**
   * The pointer of a creation or of a copy made in Drive was written: with the
   * proof of that creation, used up here, or the key of that copy. When the
   * pointer landed in a shared drive, the grant of that drive is posed: its
   * members get the document through the teams of the drive. 409 when the
   * document was moved at `as_of` or after.
   */
  app.post("/twake-service/documents/:docId/grants/", ...admin, expressWrap(async (req, res) => {
    const docId = req.params.docId;
    if (!await ownerIdOf(db(), docId)) { return noDocument(res); }
    const asOf = req.body?.as_of ? asOfParam(req.body.as_of) : null;
    const { creation_proof: proof, copy_key: key } = req.body ?? {};
    // The move date, the proof and the grant are read and written under the same lock
    const done = await inTransaction(db(), async (m) => {
      await lockDocument(m, docId);
      if (asOf && !await isNotStale(m, docId, "moved_at", asOf, { newer: true })) { return 409; }
      const proven = typeof proof === "string" ? await useCreationProof(m, docId, proof) :
        typeof key === "string" && await isCopyKeyOf(m, docId, key);
      if (!proven) { return 403; }
      const role = req.body.role ?? "editor";
      // Before anything moves: a move commits apart from this transaction
      if (req.body.source_id && role !== "reader" && role !== "editor") {
        throw new ApiError("role is reader or editor", 400);
      }
      // A grant replayed must not move a document moved in Grist since, unless its first move is still due
      const [known] = req.body.source_id ?
        await grantsOf(m, { docId, kind: "shared_drive", id: String(req.body.source_id) }) : [];
      const due = !known || Boolean(known.move_pending_at);
      // The folder of a creation is only known where its pointer landed: in the drive it was made for, or it leaves
      if (due) { await leaveDriveWorkspace(db(), m, docId, (sharingId) => sharingId !== req.body.source_id); }
      if (!req.body.source_id) { return 200; }
      // Created or copied in the drive: the document goes to its workspace, where Grist rebuilds its groups
      if (due) {
        await moveIntoDrive(db(), m, docId, String(req.body.source_id));
        await relinkGrants(m, docId);
      }
      const posed = await poseGrant(m, docId, {
        source_kind: "shared_drive", source_id: String(req.body.source_id), organization_id: null, external_id: null,
        owner_instance: req.body.owner_instance ?? null, name: req.body.name ?? null, role,
      });
      // The workspace may come after the document: the next state of the drive takes it in
      if (due) { await settlePendingMove(m, docId, String(req.body.source_id)); }
      return posed;
    });
    if (done === 409) { return res.status(409).json({ applied: false }); }
    if (done === 403) { return res.status(403).json({ reason: "no_proof" }); }
    if (done === 200) { return res.json({ applied: true }); }
    const { grant, created } = done;
    if (created) { await publishGrant(EVENT_TYPES.grantCreated, grant); }
    res.status(created ? 201 : 200).json(grantOf(grant));
  }));

  app.delete("/twake-service/documents/:docId/grants/:grantId/", ...admin, expressWrap(async (req, res) => {
    const found = (await grantsOf(db().connection.manager, { docId: req.params.docId }))
      .find((g) => g.id === req.params.grantId);
    if (!found) { return res.status(404).json({ reason: "no_grant" }); }
    // The event names the members read before the removal: they are the ones whose pointers change
    const members = await teamMembersOf(db(), found);
    await inTransaction(db(), (m) => removeGrant(m, found));
    await publishGrant(EVENT_TYPES.grantDeleted, found, members);
    res.status(204).end();
  }));

  app.get("/twake-service/grants/", ...admin, expressWrap(async (req, res) => {
    const kind = typeof req.query.source_kind === "string" ? req.query.source_kind : undefined;
    const id = typeof req.query.source_id === "string" ? req.query.source_id : undefined;
    res.json({ results: (await grantsOf(db().connection.manager, { kind, id })).map(grantOf), next: null });
  }));

  app.get("/twake-service/grants/:grantId/", ...admin, expressWrap(async (req, res) => {
    const found = await grantById(db().connection.manager, req.params.grantId);
    if (!found) { return res.status(404).json({ reason: "no_grant" }); }
    res.json(grantOf(found));
  }));

  const sourceParam = (body: any) => {
    const kind = body?.source_kind, id = body?.source_id;
    if ((kind !== "shared_drive" && kind !== "group") || typeof id !== "string" || !id.trim()) {
      throw new ApiError("source_kind (shared_drive or group) and source_id", 400);
    }
    return { kind: kind as string, id: id as string };
  };

  const reportsOf = (grants: GrantRow[], change: Change) =>
    Promise.all(grants.map((g) => membersReport(db(), g.doc_id, change)));

  // The complete list of the members of the source of a grant, read at as_of; 409 when a newer one was given
  app.put("/twake-service/grants/:grantId/members/", ...admin, expressWrap(async (req, res) => {
    const found = await grantById(db().connection.manager, req.params.grantId);
    if (!found) { return res.status(404).json({ reason: "no_grant" }); }
    const change = await inTransaction(db(), (m) =>
      writeMembers(db(), m, found.source_kind, found.source_id, membersParam(req.body?.members), asOfParam(req.body?.as_of)));
    if (found.source_kind === "shared_drive") { await syncDriveWorkspace(db(), found.source_id); }
    if (!change) { return res.status(409).json({ as_of: ["A more recent list of members was already given."] }); }
    res.json(await membersReport(db(), found.doc_id, change));
  }));

  // The members of a source: the complete list (PUT, at as_of) or who joined and who left (POST, at at)
  app.put("/twake-service/grants/members/", ...admin, expressWrap(async (req, res) => {
    const { kind, id } = sourceParam(req.body);
    const asOf = asOfParam(req.body?.as_of);
    const [owner] = membersParam(req.body?.owner ? [req.body.owner] : []);
    const done = await inTransaction(db(), async (m) => {
      const change = await writeMembers(db(), m, kind, id, membersParam(req.body?.members), asOf, owner);
      return change && { change, grants: await grantsToReport(m, kind, id, asOf) };
    });
    if (kind === "shared_drive") { await syncDriveWorkspace(db(), id); }
    res.json({ documents: done ? await reportsOf(done.grants, done.change) : [] });
  }));
  app.post("/twake-service/grants/members/", ...admin, expressWrap(async (req, res) => {
    const { kind, id } = sourceParam(req.body);
    const change = await inTransaction(db(), async (m) => {
      const before = await listOf(m, kind, id);
      const done = await changeMembers(db(), m, kind, id,
        { add: membersParam(req.body?.add ?? []), remove: membersParam(req.body?.remove ?? []) }, asOfParam(req.body?.at));
      await keepReported(m, kind, id, before);
      return done;
    });
    if (kind === "shared_drive") { await syncDriveWorkspace(db(), id); }
    res.json({ documents: await reportsOf(await grantsOf(db().connection.manager, { kind, id }), change) });
  }));

  // Grist gives the accesses of the teams itself: there is nothing to recompute
  app.post("/twake-service/grants/recompute/", ...admin, (_req, res) => {
    res.json({ documents: 0, restored: 0, removed: 0, next: null });
  });

  /**
   * A copy of a pointer made in Drive (M5, M6): a new document where the documents of whoever copied go, owned by
   * her, without the shares of the source.
   * Made once per key: the key of a copy made before gives the same document.
   * Grist reads the source with a permit for it alone, and imports it as her.
   * 404 when the source is gone, 403 when she may not read it.
   */
  app.post("/twake-service/documents/:docId/copies/", ...admin, expressWrap(async (req, res) => {
    const sourceId = req.params.docId;
    const key = typeof req.body?.key === "string" && req.body.key ? req.body.key : null;
    if (!key) { throw new ApiError("key is required", 400); }
    const known: { doc_id: string }[] = await db().connection.query(
      `SELECT doc_id FROM twake_copies WHERE copy_key = $1`, [key]);
    if (known.length) { return res.json({ id: known[0].doc_id, created: false }); }
    if (!await ownerIdOf(db(), sourceId)) { return noDocument(res); }
    const instance = req.body.author_instance ?? req.body.owner_instance;
    const copierId = typeof instance === "string" ?
      await authorIdOf(db(), instance, req.body.author_email ?? req.body.owner_email) :
      typeof req.body.sub === "string" ? await userIdOf(db(), req.body.sub) : null;
    if (!copierId) { return res.status(404).json({ reason: "no_user" }); }
    // A role of her own: the public link lets anyone read, it gives nobody a copy
    const role = await ownRoleOf(db(), sourceId, copierId);
    const source = role ? await db().getDoc({ urlId: sourceId, userId: copierId }).catch(() => null) : null;
    if (!source || !role) { return res.status(403).json({ reason: "forbidden" }); }
    const title = typeof req.body.title === "string" && req.body.title.trim() ? req.body.title.trim() : source.name;
    const id = await copyDocument(gristServer, sourceId, copierId, role, title);
    // Two deliveries of the same copy at once: the first one written stays, the other copy goes to the trash of Grist
    const kept: { doc_id: string }[] = await db().connection.query(
      `INSERT INTO twake_copies (copy_key, doc_id) VALUES ($1, $2) ON CONFLICT (copy_key) DO UPDATE SET copy_key = EXCLUDED.copy_key
        RETURNING doc_id`, [key, id]).then((r: any) => Array.isArray(r[0]) ? r[0] : r);
    if (kept[0]?.doc_id !== id) {
      await db().softDeleteDocument({ urlId: id, userId: copierId });
      return res.json({ id: kept[0].doc_id, created: false });
    }
    res.status(201).json({ id, created: true });
  }));

  // Every person the Workplace knows, for the night pass
  app.get("/twake-service/users/", ...admin, expressWrap(async (_req, res) => {
    res.json({ results: await allPeople(db()), next: null });
  }));

  /**
   * A pointer moved between a Drive and a shared drive, or between two drives:
   * the document leaves the grant of the drive left and enters the one of the
   * drive entered. Only an owner may do it, as it gives and takes accesses, and
   * only the creator may take it out of a drive. In the drive of an
   * organization nobody acts: the move is accepted when the
   * document is in the drive it leaves, or already in the one it enters.
   * shortcut: one date for every move of a document, where Docs keeps one per drive; a move delivered late after a
   * newer one is refused even when it touches other drives. Upgrade when moves between three drives come in a row.
   */
  const moveGesture = async (req: express.Request, res: express.Response) => {
    const docId = req.params.docId;
    const asOf = asOfParam(req.body.as_of);
    if (!await ownerIdOf(db(), docId)) { return noDocument(res); }
    const left: string | undefined = typeof req.body.left === "string" && req.body.left ? req.body.left : undefined;
    const arrived = req.body.arrived && typeof req.body.arrived.source_id === "string" ? req.body.arrived : undefined;
    const instance = req.body.author_instance ?? req.body.owner_instance;
    let authorId: number | null = null;
    if (typeof instance === "string") {
      authorId = await authorIdOf(db(), instance, req.body.author_email ?? req.body.owner_email);
      if (!authorId) { return res.status(403).json({ reason: "unknown_author" }); }
      const doc = await db().getDoc({ urlId: docId, userId: authorId, showAll: true }).catch(() => null);
      if (doc?.access !== "owners") { return res.status(403).json({ reason: "forbidden" }); }
      // As Docs, which gives the owner of a drive no right over its documents: in Grist she owns them by inheritance
      if (left && left !== arrived?.source_id && doc.createdBy !== authorId) {
        return res.status(403).json({ reason: "forbidden" });
      }
    } else {
      const held = new Set((await grantsOf(db().connection.manager, { docId, kind: "shared_drive" })).map((g) => g.source_id));
      if (!(left && held.has(left)) && !(arrived && held.has(arrived.source_id))) {
        // An older move that brought it in the drive it leaves may still come: the side service tries this one again
        return res.status(403).json({ reason: left ? "unproven" : "forbidden" });
      }
    }
    const done = await inTransaction(db(), async (m) => {
      if (!await isNotStale(m, docId, "moved_at", asOf)) { return null; }
      // Out of the drive, out of its workspace, which the members of the drive reach: before the grant goes, so that a
      // failure keeps the move to be tried again
      const due = Boolean(left && left !== arrived?.source_id) &&
        await leaveDriveWorkspace(db(), m, docId, (sharingId) => sharingId === left, arrived?.source_id);
      let posed: GrantRow | null = null;
      let taken: GrantRow | null = null;
      if (arrived) {
        const result = await poseGrant(m, docId, {
          source_kind: "shared_drive", source_id: arrived.source_id, organization_id: null, external_id: null,
          owner_instance: arrived.owner_instance ?? null, name: arrived.name ?? null, role: "editor",
        });
        if (result.created) { posed = result.grant; }
        if (due) { await settlePendingMove(m, docId, arrived.source_id); }
        // The members the stack read with the move; without them, those the teams of the drive already hold
        if (Array.isArray(arrived.members) && arrived.members_as_of) {
          await writeMembers(db(), m, "shared_drive", arrived.source_id, membersParam(arrived.members),
            asOfParam(arrived.members_as_of));
        }
      }
      if (left && left !== arrived?.source_id) {
        taken = (await grantsOf(m, { docId, kind: "shared_drive", id: left }))[0] ?? null;
        if (taken) { await removeGrant(m, taken); }
      }
      await keepDate(m, docId, "moved_at", asOf);
      return { posed, taken };
    });
    if (!done) { return res.status(409).json({ reason: "stale" }); }
    if (arrived) { await syncDriveWorkspace(db(), arrived.source_id); }
    if (done.posed) { await publishGrant(EVENT_TYPES.grantCreated, done.posed); }
    if (done.taken) { await publishGrant(EVENT_TYPES.grantDeleted, done.taken, await teamMembersOf(db(), done.taken)); }
    res.json({});
  };

  /**
   * A gesture made on a pointer in Drive, done in the name of its author and
   * dated: 200 applied, 409 when an equal or newer one of the same kind was,
   * 403 when Grist refuses it to her or she is not known on her instance, 404
   * when the document is not there.
   */
  app.post("/twake-service/documents/:docId/gestures/apply/", ...admin, expressWrap(async (req, res) => {
    const docId = req.params.docId;
    if (req.body?.field === "move") { return moveGesture(req, res); }
    const gesture = GESTURES[req.body?.field];
    if (!gesture) { throw new ApiError("field: title, trash, restore or move", 400); }
    const asOf = asOfParam(req.body.as_of);
    if (!await ownerIdOf(db(), docId)) { return noDocument(res); }
    const instance = req.body.author_instance ?? req.body.owner_instance;
    const authorId = typeof instance === "string" ?
      await authorIdOf(db(), instance, req.body.author_email ?? req.body.owner_email) : null;
    if (!authorId) { return res.status(403).json({ reason: "unknown_author" }); }
    const scope = { urlId: docId, userId: authorId, showAll: true };
    const result = await inTransaction(db(), async (manager) => {
      if (!await isNotStale(manager, docId, gesture.field, asOf)) { return 409; }
      let applied: QueryResult<unknown>;
      if (req.body.field === "title") {
        const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
        if (!title) { throw new ApiError("title is required", 400); }
        applied = await db().updateDocument(scope, { name: title }, manager);
      } else {
        // shortcut: the trash of Grist takes no transaction, so it commits apart from the date; a crash between the
        // two leaves the date unset and a replay applies it again, which changes nothing
        applied = req.body.field === "trash" ? await db().softDeleteDocument(scope) : await db().undeleteDocument(scope);
      }
      if (applied.status === 403 || applied.status === 404) { return 403; }
      db().unwrapQueryResult(applied);
      await keepDate(manager, docId, gesture.field, asOf);
      return 200;
    });
    if (result === 200) {
      const author = (await peopleByIds(db(), [authorId])).get(authorId);
      await publisher.publish(makeEvent(gesture.event, { id: docId },
        { id: randomUUID(), now: new Date(), actor: author?.sub }));
    }
    res.status(result).json(result === 200 ? {} : { reason: result === 409 ? "stale" : "forbidden" });
  }));
}
