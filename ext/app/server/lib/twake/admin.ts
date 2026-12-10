import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { QueryResult } from "app/gen-server/lib/homedb/Interfaces";
import { expressWrap } from "app/server/lib/expressWrap";
import { EVENT_TYPES, EventType, makeEvent } from "app/server/lib/twake/events";
import { Publisher } from "app/server/lib/twake/publisher";
import { roleOf } from "app/server/lib/twake/roles";
import {
  allPeople, authorIdOf, GestureField, isNotStale, keepDate, peopleByIds, Person, useCreationProof, userIdOf,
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

/** The documents a person reaches, from her personal site and from those of the people who share with her. */
async function entryPointsOf(db: HomeDBManager, userId: number): Promise<EntryPoint[]> {
  const workspaces = db.unwrapQueryResult(await db.getOrgWorkspaces({ userId, showAll: true }, 0));
  const found = new Map<string, EntryPoint>();
  for (const ws of workspaces) {
    if (ws.isSupportWorkspace) { continue; }
    for (const doc of ws.docs ?? []) {
      const role = roleOf(doc.access);
      if (!role || doc.trunkId) { continue; }
      found.set(doc.id, {
        id: doc.id, title: doc.name, role, deleted: Boolean(doc.removedAt || ws.removedAt), in_drive: false,
      });
    }
  }
  return [...found.values()];
}

/** An owner of the document, whose rights read everything about it: a direct owner, else the owner of its personal site. */
export async function ownerIdOf(db: HomeDBManager, docId: string): Promise<number | null> {
  const rows: { user_id: number }[] = await db.connection.query(
    `SELECT user_id FROM (
       SELECT gu.user_id, 0 AS rank FROM acl_rules a JOIN groups g ON g.id = a.group_id
         JOIN group_users gu ON gu.group_id = g.id WHERE a.doc_id = $1 AND g.name = 'owners'
       UNION ALL
       SELECT o.owner_id, 1 FROM docs d JOIN workspaces w ON w.id = d.workspace_id JOIN orgs o ON o.id = w.org_id
         WHERE d.id = $1 AND o.owner_id IS NOT NULL
     ) owners ORDER BY rank, user_id LIMIT 1`, [docId]);
  return rows[0]?.user_id ?? null;
}

const noDocument = (res: express.Response) => res.status(404).json({ reason: "no_document" });

function asOfParam(value: unknown): Date {
  const at = typeof value === "string" ? new Date(value) : null;
  if (!at || isNaN(at.getTime())) { throw new ApiError("as_of is required", 400); }
  return at;
}

const GESTURES: Record<string, { field: GestureField, event: EventType }> = {
  title: { field: "title_at", event: EVENT_TYPES.documentUpdated },
  trash: { field: "trash_at", event: EVENT_TYPES.documentTrashed },
  restore: { field: "trash_at", event: EVENT_TYPES.documentRestored },
};

export function addAdminEndpoints(app: express.Express, admin: express.RequestHandler[],
  db: () => HomeDBManager, publisher: Publisher) {

  /**
   * The entry points of up to 200 people named by sub or e-mail (`people`), or
   * by their instance (`instances`, the owner of an instance), keyed as asked.
   * With `within`, only that document, and `others` lists it when it is not one.
   */
  app.post("/twake/entry-points/", ...admin, expressWrap(async (req, res) => {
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
  app.get("/twake/documents/:docId/", ...admin, expressWrap(async (req, res) => {
    const docId = req.params.docId;
    const ownerId = await ownerIdOf(db(), docId);
    if (!ownerId) { return noDocument(res); }
    const scope = { urlId: docId, userId: ownerId, showAll: true };
    const doc = await db().getDoc(scope);
    const access = db().unwrapQueryResult(
      await db().getDocAccess(scope, { flatten: true, excludeUsersWithoutAccess: true }));
    const people = await peopleByIds(db(), access.users.map((u) => u.id));
    const accessors: (Person & { role: string })[] = access.users.flatMap((u) => {
      const role = roleOf(u.access);
      const person = people.get(u.id);
      return role && person ? [{ ...person, role }] : [];
    });
    res.json({
      id: doc.id,
      title: doc.name,
      parent_id: null,
      root_id: doc.id,
      deleted: Boolean(doc.removedAt || doc.workspace?.removedAt),
      owners: accessors.filter((a) => a.role === "owner"),
      accessors,
      tree_accessors: accessors,
      grants: [],
    });
  }));

  /**
   * The pointer a creation from Drive asked for was written: its proof is used
   * up. The grant of a shared drive that would come with it is not made yet
   * (the groups of Grist, lot 5): 409, which the side service takes as an end.
   */
  app.post("/twake/documents/:docId/grants/", ...admin, expressWrap(async (req, res) => {
    const docId = req.params.docId;
    if (!await ownerIdOf(db(), docId)) { return noDocument(res); }
    const proof = req.body?.creation_proof;
    if (typeof proof !== "string" || !await useCreationProof(db(), docId, proof)) {
      return res.status(403).json({ reason: "no_proof" });
    }
    if (req.body.source_kind) { return res.status(409).json({ reason: "no_drive_grants_yet" }); }
    res.status(201).json({});
  }));

  // Grist has no grants yet (lot 5): every source has none, and there is nothing to recompute
  app.get("/twake/grants/", ...admin, (_req, res) => { res.json({ results: [], next: null }); });
  app.put("/twake/grants/members/", ...admin, (_req, res) => { res.json({ documents: [] }); });
  app.post("/twake/grants/members/", ...admin, (_req, res) => { res.json({ documents: [] }); });
  app.post("/twake/grants/recompute/", ...admin, (_req, res) => {
    res.json({ documents: 0, restored: 0, removed: 0, next: null });
  });

  /**
   * A copy of a pointer made in Drive. shortcut: Grist copies a document only
   * with the credentials of whoever copies, which the service does not hold:
   * the copy is not made, and the side service removes the copied pointer, which
   * would open the original. Upgrade with a copy run on the doc worker.
   */
  app.post("/twake/documents/:docId/copies/", ...admin, (_req, res) => {
    noDocument(res);
  });

  // Every person the Workplace knows, for the night pass
  app.get("/twake/users/", ...admin, expressWrap(async (_req, res) => {
    res.json({ results: await allPeople(db()), next: null });
  }));

  /**
   * A gesture made on a pointer in Drive, done in the name of its author and
   * dated: 200 applied, 409 when an equal or newer one of the same kind was,
   * 403 when Grist refuses it to her or she is not known on her instance, 404
   * when the document is not there.
   */
  app.post("/twake/documents/:docId/gestures/apply/", ...admin, expressWrap(async (req, res) => {
    const docId = req.params.docId;
    // A move between drives gives or takes accesses through the groups of Grist, which come with lot 5: refused, the
    // side service sends the pointer back where it was
    if (req.body?.field === "move") { return res.status(403).json({ reason: "no_drive_grants_yet" }); }
    const gesture = GESTURES[req.body?.field];
    if (!gesture) { throw new ApiError("field: title, trash, restore or move", 400); }
    const asOf = asOfParam(req.body.as_of);
    if (!await ownerIdOf(db(), docId)) { return noDocument(res); }
    const instance = req.body.author_instance ?? req.body.owner_instance;
    const authorId = typeof instance === "string" ?
      await authorIdOf(db(), instance, req.body.author_email ?? req.body.owner_email) : null;
    if (!authorId) { return res.status(403).json({ reason: "unknown_author" }); }
    const scope = { urlId: docId, userId: authorId, showAll: true };
    const result = await db().connection.transaction(async (manager) => {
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
