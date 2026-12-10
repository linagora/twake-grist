import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { RequestWithLogin } from "app/server/lib/Authorizer";
import { expressWrap } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import log from "app/server/lib/log";
import { trustOrigin } from "app/server/lib/requestUtils";
import { EVENT_TYPES, makeEvent, parsePlacement } from "app/server/lib/twake/events";
import { Publisher } from "app/server/lib/twake/publisher";
import { sessionReply } from "app/server/lib/twake/session";
import { homeWorkspace, keepCreationProof } from "app/server/lib/twake/store";

import { randomBytes, randomUUID } from "crypto";
import * as express from "express";
import * as path from "path";

/**
 * The routes the browser reaches, under /twake-ui/: the routes of the side
 * service stay under /twake/, which the ingress does not publish.
 */
export const BROWSER_PREFIX = "/twake-ui";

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
  body: JSON.stringify({ instance: params.get("instance"), dir_id: params.get("dir_id") }),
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

  app.get(`${BROWSER_PREFIX}/new`, userId, expressWrap(async (req, res) => {
    if (!signedIn(db(), req)) {
      const next = new URL(req.originalUrl, gristServer.getHomeUrl(req));
      return res.redirect(await gristServer.getSigninUrl(req, { nextUrl: next }));
    }
    res.type("html").send(NEW_PAGE);
  }));

  // "Create > Grist" in a folder of Drive: a document in the Home workspace of
  // the person, whose pointer goes in that folder
  app.post(`${BROWSER_PREFIX}/api/documents`, userId, express.json(), expressWrap(async (req, res) => {
    if (!trustOrigin(req) || req.headers["x-requested-with"] !== "XMLHttpRequest") {
      throw new ApiError("not from Grist itself", 403);
    }
    if (!signedIn(db(), req)) { throw new ApiError("sign in first", 401); }
    const placement = parsePlacement(req.body?.instance, req.body?.dir_id);
    if (!placement) { throw new ApiError("instance and dir_id are required", 400); }
    const mreq = req as RequestWithLogin;
    const email = mreq.user?.loginEmail;
    const user = email ? await db().getUserByLogin(email) : null;
    if (!user?.personalOrg) { throw new ApiError("no personal site", 403); }
    const scope = { userId: mreq.userId! };
    const workspaces = db().unwrapQueryResult(await db().getOrgWorkspaces(scope, user.personalOrg.id));
    const home = homeWorkspace(workspaces);
    if (!home) { throw new ApiError("no workspace in the personal site", 403); }
    const doc =db().unwrapQueryResult(await db().addDocument(scope, home.id, { name: NEW_DOCUMENT_NAME }));
    // The proof that this creation asked for a pointer in that folder: the grant of a shared drive takes it
    const proof = randomBytes(32).toString("base64url");
    await keepCreationProof(db(), doc.id, proof);
    const creator = user.options?.ssoExtraInfo?.sub;
    await publisher.publish(makeEvent(EVENT_TYPES.documentCreated,
      { id: doc.id, title: doc.name, ...(creator ? { creator } : {}), placement: { ...placement, proof } },
      { id: randomUUID(), now: new Date(), actor: creator }))
      .catch((err) => log.warn(`twake: created event of ${doc.id} not published: ${err.message}`));
    res.json({ id: doc.id, url: await gristServer.getResourceUrl(doc) });
  }));
}
