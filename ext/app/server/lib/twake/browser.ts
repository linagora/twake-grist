import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { RequestWithLogin } from "app/server/lib/Authorizer";
import { expressWrap } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import log from "app/server/lib/log";
import { trustOrigin } from "app/server/lib/requestUtils";
import {
  grantEventOf, grantOf, grantsOf, grantsWithMembers, poseGrant, removeGrant, teamMembersOf, teamPeople,
} from "app/server/lib/twake/grants";
import { driveWorkspaceOf } from "app/server/lib/twake/drives";
import { EVENT_TYPES, makeEvent, parsePlacement } from "app/server/lib/twake/events";
import { Publisher } from "app/server/lib/twake/publisher";
import { sessionReply } from "app/server/lib/twake/session";
import { isSiteMember, organizationOfDoc, siteOf } from "app/server/lib/twake/sites";
import { documentHomeOf, keepCreationProof, ownerIdOf } from "app/server/lib/twake/store";

import { createHash, randomBytes, randomUUID } from "crypto";
import * as express from "express";
import * as path from "path";

// The pseudo-person of Grist that stands for anyone with the link
const EVERYONE = "everyone@getgrist.com";

/**
 * The routes the browser reaches, under /twake/: the routes of the side
 * service stay under /twake-service/, which the ingress does not publish.
 */
export const BROWSER_PREFIX = "/twake";

const NEW_DOCUMENT_NAME = "Untitled document";

/**
 * The page of "Create > Grist": opened, it creates the document by a POST of the page itself, from the origin of
 * Grist, so that another site cannot post the creation in the name of the person.
 */
const NEW_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Grist</title></head>
<body><p id="status">…</p>
<script>
const params = new URLSearchParams(location.search);
fetch("${BROWSER_PREFIX}/api/documents", {
  method: "POST",
  credentials: "same-origin",
  headers: { "content-type": "application/json", "x-requested-with": "XMLHttpRequest" },
  body: JSON.stringify({ instance: params.get("instance"), dir_id: params.get("dir_id"), drive_id: params.get("drive_id") }),
}).then(async (res) => {
  if (!res.ok) { throw new Error(res.status); }
  location.replace((await res.json()).url);
}).catch(() => { document.getElementById("status").textContent = "The document could not be created."; });
</script></body></html>`;

const SHARE_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Grist</title></head>
<body style="margin:0"><div id="root"></div><script src="${BROWSER_PREFIX}/static/share.js"></script></body></html>`;

/** The pages that may frame the share dialog, TWAKE_SHARE_FRAME_ANCESTORS (those of Drive); without it, none */
export function frameAncestors(configured = process.env.TWAKE_SHARE_FRAME_ANCESTORS): string {
  return configured?.trim() || "'none'";
}

/** The roles of Grist the dialog gives a group, as the grant keeps them: a group reads or edits, it owns nothing */
const ROLE_OF_GROUP: Record<string, string> = { viewers: "reader", editors: "editor" };

/** The id the stack gives a group of an organization, which its grant keeps as source: GroupDocID of cozy-stack */
export const groupDocId = (organizationId: string, externalId: string) =>
  "b2b-group-" + createHash("sha256").update(`${organizationId.trim()}\0${externalId.trim()}`).digest("hex").slice(0, 32);

/** Whether a group lies in an organization, as the side service reads it in the directory */
async function groupExists(organizationId: string, externalId: string): Promise<boolean> {
  const base = process.env.TWAKE_SIDE_SERVICE_URL;
  if (!base) { throw new ApiError("the directory cannot be asked", 503); }
  const res = await fetch(`${base}/v1/organizations/${encodeURIComponent(organizationId)}/groups/${encodeURIComponent(externalId)}/exists`,
    { headers: { authorization: `Bearer ${process.env.TWAKE_SIDE_SERVICE_TOKEN ?? ""}` } });
  if (!res.ok) { throw new ApiError("the directory cannot be asked", 503); }
  return Boolean((await res.json() as { exists?: boolean }).exists);
}

/** How many people a group holds, as the side service reads it in the directory; null for an unknown group */
async function groupMemberCount(organizationId: string, externalId: string): Promise<number | null> {
  const base = process.env.TWAKE_SIDE_SERVICE_URL;
  if (!base) { throw new ApiError("the directory cannot be asked", 503); }
  const res = await fetch(`${base}/v1/organizations/${encodeURIComponent(organizationId)}/groups/${encodeURIComponent(externalId)}/members/count`,
    { headers: { authorization: `Bearer ${process.env.TWAKE_SIDE_SERVICE_TOKEN ?? ""}` } });
  if (res.status === 404) { return null; }
  if (!res.ok) { throw new ApiError("the directory cannot be asked", 503); }
  return (await res.json() as { member_count: number }).member_count;
}

function signedIn(db: HomeDBManager, req: express.Request) {
  const mreq = req as RequestWithLogin;
  return Boolean(mreq.userId && mreq.userId !== db.getAnonymousUserId());
}

/** The front of the extension (the Twake bar, the share page), built into ext/assets of the image */
const ASSETS = path.join(process.cwd(), "ext", "assets");

export function addBrowserEndpoints(gristServer: GristServer, app: express.Express, publisher: Publisher) {
  const userId = gristServer.getUserIdMiddleware();
  const db = () => gristServer.getHomeDBManager();

  app.use(`${BROWSER_PREFIX}/static`, express.static(ASSETS, { fallthrough: false, maxAge: "1h" }));

  // The share dialog, the service of the intent SHARE that Drive frames
  app.get(`${BROWSER_PREFIX}/share/`, (req, res) => {
    res.set("Content-Security-Policy", `frame-ancestors ${frameAncestors()}`);
    res.type("html").send(SHARE_PAGE);
  });

  /**
   * The accesses of a document, for anyone who has it: Grist gives them whole
   * to an owner only, and the share dialog shows them to everyone (P9). They
   * are read with the rights of an owner once Grist says the person may read
   * the document; changing them still goes through Grist, owners only.
   */
  app.get(`${BROWSER_PREFIX}/api/documents/:docId/accesses`, userId, expressWrap(async (req, res) => {
    if (!signedIn(db(), req)) { throw new ApiError("sign in first", 401); }
    const me = (req as RequestWithLogin).userId!;
    // The address of a document in Grist names it by its urlId (the start of its id), which Grist resolves for her
    const docId = (await db().getDoc({ urlId: req.params.docId, userId: me }).catch(() => null))?.id ?? req.params.docId;
    const ownerId = await ownerIdOf(db(), docId);
    if (!ownerId) { throw new ApiError("no such document", 404); }
    const scope = { urlId: docId, userId: ownerId };
    // A role of her own, not the one the public link gives to anyone
    const effective = db().unwrapQueryResult(await db().getDocAccess(scope, { flatten: true, excludeUsersWithoutAccess: true }));
    const withAccess = new Set(effective.users.filter((u) => u.access && u.email !== EVERYONE).map((u) => u.id));
    if (!withAccess.has(me) && !(await teamPeople(db(), docId)).has(me)) { throw new ApiError("no access", 403); }
    const all = db().unwrapQueryResult(await db().getDocAccess(scope));
    // The guests of the site with no access to this document are left out
    res.json({
      ...all,
      users: all.users.filter((u) => withAccess.has(u.id) || u.email === EVERYONE),
      // Who has it through a shared drive or a group: Grist does not list them, the dialog shows them apart (S8)
      twake_grants: await grantsWithMembers(db(), docId),
    });
  }));

  /**
   * The person signed in and the id of the document, if she owns it: only an owner shares it with a group, from Grist
   * itself. The address may name the document by its urlId; a fork is not shared.
   */
  const ownerOfDoc = async (req: express.Request, urlId: string) => {
    if (!trustOrigin(req) || req.headers["x-requested-with"] !== "XMLHttpRequest") {
      throw new ApiError("not from Grist itself", 403);
    }
    if (!signedIn(db(), req)) { throw new ApiError("sign in first", 401); }
    const me = (req as RequestWithLogin).userId!;
    const doc = await db().getDoc({ urlId, userId: me }).catch(() => null);
    if (doc?.access !== "owners") { throw new ApiError("only an owner shares with a group", 403); }
    if (doc.trunkId) { throw new ApiError("a fork is not shared with a group", 403); }
    return { user: (req as RequestWithLogin).user, docId: doc.id };
  };

  /**
   * Shares a document with a group of the organization of the owner (G1): the
   * grant of the group, whose members the side service reads in the directory.
   * The group must be one of her organization, as the directory says it.
   */
  app.post(`${BROWSER_PREFIX}/api/documents/:docId/grants`, userId, express.json(), expressWrap(async (req, res) => {
    const { user, docId } = await ownerOfDoc(req, req.params.docId);
    const organizationId = String(req.body?.organization_id ?? "");
    const externalId = String(req.body?.external_id ?? "");
    const role = ROLE_OF_GROUP[req.body?.role];
    if (!organizationId || !externalId || !role) { throw new ApiError("organization_id, external_id and role", 400); }
    // The organization of the site of the document; in a personal site, that of its owner
    const ofSite = await organizationOfDoc(db(), docId);
    const ofDocument = ofSite ?? user?.options?.ssoExtraInfo?.organizationId;
    // Only a member of the site of the organization reaches its groups: not a guest of the site, by an e-mail typed,
    // nor someone who left the organization since her login
    const site = ofDocument ? await siteOf(db(), ofDocument) : null;
    const inSite = !site || await isSiteMember(db(), site.org_id, user?.loginEmail ?? "");
    if (ofDocument !== organizationId || !inSite) {
      throw new ApiError("a group of another organization cannot be shared with", 403);
    }
    if (!await groupExists(organizationId, externalId)) { throw new ApiError("unknown group", 400); }
    const { grant, created } = await db().connection.transaction((m) => poseGrant(m, docId, {
      source_kind: "group", source_id: groupDocId(organizationId, externalId), organization_id: organizationId,
      external_id: externalId, owner_instance: null, name: typeof req.body.name === "string" ? req.body.name : null, role,
    }));
    if (created) {
      await publisher.publish(makeEvent(EVENT_TYPES.grantCreated, grantEventOf(grant) as any,
        { id: randomUUID(), now: new Date(), actor: user?.options?.ssoExtraInfo?.sub }));
    }
    res.status(created ? 201 : 200).json(grantOf(grant));
  }));

  // The role of a group on the document changed, or the group taken away (G6, G7); a drive is changed in Drive
  app.patch(`${BROWSER_PREFIX}/api/documents/:docId/grants/:grantId`, userId, express.json(),
    expressWrap(async (req, res) => {
      const { docId } = await ownerOfDoc(req, req.params.docId);
      const found = (await grantsOf(db().connection.manager, { docId, kind: "group" })).find((g) => g.id === req.params.grantId);
      const role = ROLE_OF_GROUP[req.body?.role];
      if (!found) { throw new ApiError("no such group on the document", 404); }
      if (!role) { throw new ApiError("role", 400); }
      const { grant } = await db().connection.transaction((m) => poseGrant(m, docId, { ...found, role }));
      // The side service reads the members again and brings their pointers to the new role
      await publisher.publish(makeEvent(EVENT_TYPES.grantUpdated, grantEventOf(grant) as any,
        { id: randomUUID(), now: new Date() }));
      res.json(grantOf(grant));
    }));
  app.delete(`${BROWSER_PREFIX}/api/documents/:docId/grants/:grantId`, userId, expressWrap(async (req, res) => {
    const { docId } = await ownerOfDoc(req, req.params.docId);
    const found = (await grantsOf(db().connection.manager, { docId, kind: "group" })).find((g) => g.id === req.params.grantId);
    if (!found) { throw new ApiError("no such group on the document", 404); }
    const members = await teamMembersOf(db(), found);
    await db().connection.transaction((m) => removeGrant(m, found));
    await publisher.publish(makeEvent(EVENT_TYPES.grantDeleted, { ...grantEventOf(found), members } as any,
      { id: randomUUID(), now: new Date() }));
    res.status(204).end();
  }));

  /**
   * How many people a group of her organization holds, for the share dialog: the suggestions of the Workplace count
   * only her contacts, without her. Another organization's directory is not hers to read.
   */
  app.get(`${BROWSER_PREFIX}/api/groups/:organizationId/:externalId/member-count`, userId, expressWrap(async (req, res) => {
    if (!signedIn(db(), req)) { throw new ApiError("sign in first", 401); }
    const { organizationId, externalId } = req.params;
    if ((req as RequestWithLogin).user?.options?.ssoExtraInfo?.organizationId !== organizationId) {
      throw new ApiError("a group of her organization only", 403);
    }
    const count = await groupMemberCount(organizationId, externalId);
    if (count === null) { throw new ApiError("unknown group", 404); }
    res.json({ member_count: count });
  }));

  // The id token of the SSO and the Workplace of the person, for the Twake bar and the share page
  app.get(`${BROWSER_PREFIX}/api/session`, userId, expressWrap(async (req, res) => {
    // It carries the token of the person: no cache keeps it
    res.set("Cache-Control", "no-store");
    if (!signedIn(db(), req)) { return res.status(401).json({ refresh: true }); }
    const mreq = req as RequestWithLogin;
    const reply = sessionReply(mreq.session?.oidc?.idToken, mreq.user?.options?.ssoExtraInfo, Date.now() / 1000,
      mreq.user?.loginEmail ?? "");
    res.status(reply.status).json(reply.body);
  }));

  /**
   * The address a pointer opens: the document in its site. Grist sends `/doc/<id>` to the merged site, which finds
   * no document of a team site by the short id it redirects to. Without access, Grist's own page says so.
   */
  app.get(`${BROWSER_PREFIX}/open/:docId`, userId, expressWrap(async (req, res) => {
    if (!signedIn(db(), req)) {
      const next = new URL(req.originalUrl, gristServer.getHomeUrl(req));
      return res.redirect(await gristServer.getSigninUrl(req, { nextUrl: next }));
    }
    const doc = await db().getDoc({ urlId: req.params.docId, userId: (req as RequestWithLogin).userId! })
      .catch(() => null);
    const url = new URL(doc ? await gristServer.getResourceUrl(doc) : `/doc/${encodeURIComponent(req.params.docId)}`,
      gristServer.getHomeUrl(req));
    url.search = new URL(req.originalUrl, "http://x").search;
    res.redirect(url.href);
  }));

  app.get(`${BROWSER_PREFIX}/new`, userId, expressWrap(async (req, res) => {
    if (!signedIn(db(), req)) {
      const next = new URL(req.originalUrl, gristServer.getHomeUrl(req));
      return res.redirect(await gristServer.getSigninUrl(req, { nextUrl: next }));
    }
    res.type("html").send(NEW_PAGE);
  }));

  // "Create > Grist" in a folder of Drive: a document in the workspace of the drive of that folder, when the person may
  // add to it, else in the Home workspace of her personal site; its pointer goes in that folder
  app.post(`${BROWSER_PREFIX}/api/documents`, userId, express.json(), expressWrap(async (req, res) => {
    if (!trustOrigin(req) || req.headers["x-requested-with"] !== "XMLHttpRequest") {
      throw new ApiError("not from Grist itself", 403);
    }
    if (!signedIn(db(), req)) { throw new ApiError("sign in first", 401); }
    const placement = parsePlacement(req.body?.instance, req.body?.dir_id);
    if (!placement) { throw new ApiError("instance and dir_id are required", 400); }
    const mreq = req as RequestWithLogin;
    const scope = { userId: mreq.userId! };
    const driveId = typeof req.body?.drive_id === "string" ? req.body.drive_id : "";
    const inDrive = await driveWorkspaceOf(db(), placement, driveId);
    // Grist refuses a person who may not add to the workspace of the drive: her document stays personal
    const made = inDrive ? await db().addDocument(scope, inDrive, { name: NEW_DOCUMENT_NAME }) : null;
    const doc = made?.status === 200 ? made.data! : db().unwrapQueryResult(
      await db().addDocument(scope, await documentHomeOf(db(), mreq.userId!), { name: NEW_DOCUMENT_NAME }));
    const user = mreq.user;
    // The proof that this creation asked for a pointer in that folder: the grant of a shared drive takes it
    const proof = randomBytes(32).toString("base64url");
    await keepCreationProof(db(), doc.id, proof);
    const creator = user?.options?.ssoExtraInfo?.sub;
    await publisher.publish(makeEvent(EVENT_TYPES.documentCreated,
      { id: doc.id, title: doc.name, ...(creator ? { creator } : {}), placement: { ...placement, proof } },
      { id: randomUUID(), now: new Date(), actor: creator }))
      .catch((err) => log.warn(`twake: created event of ${doc.id} not published: ${err.message}`));
    res.json({ id: doc.id, url: await gristServer.getResourceUrl(doc) });
  }));
}
