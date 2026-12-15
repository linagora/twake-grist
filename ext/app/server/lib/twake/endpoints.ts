import { ApiError } from "app/common/ApiError";
import { RequestWithLogin } from "app/server/lib/Authorizer";
import { expressWrap } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import log from "app/server/lib/log";
import { addAdminEndpoints } from "app/server/lib/twake/admin";
import { makeEvent, EVENT_TYPES, parsePlacement } from "app/server/lib/twake/events";
import { Publisher } from "app/server/lib/twake/publisher";
import { keepCreationProof } from "app/server/lib/twake/store";

import { randomBytes, randomUUID, timingSafeEqual } from "crypto";
import * as express from "express";

const NEW_DOCUMENT_NAME = "Untitled document";

/**
 * The routes of the side service bypass the rights of Grist: they take the
 * bearer token TWAKE_ADMIN_TOKEN, and are closed when it is not set.
 */
export function requireAdminToken(token: string | undefined): express.RequestHandler {
  const expected = token ? Buffer.from(`Bearer ${token}`) : null;
  return (req, res, next) => {
    // Grist serves every route under /o/<org>/ too, and rewrites req.url: an ingress that hides /twake/ sees only the path as sent
    if (!req.originalUrl.startsWith("/twake/")) {
      res.status(404).json({ error: "not found" });
      return;
    }
    const given = Buffer.from(req.headers.authorization ?? "");
    if (!expected || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  };
}

function requiredString(body: any, key: string): string {
  const value = body?.[key];
  if (typeof value !== "string" || !value.trim()) { throw new ApiError(`${key} is required`, 400); }
  return value.trim();
}

export function addTwakeEndpoints(gristServer: GristServer, app: express.Express, publisher: Publisher) {
  const admin = [requireAdminToken(process.env.TWAKE_ADMIN_TOKEN), express.json()];
  const userId = gristServer.getUserIdMiddleware();
  const db = () => gristServer.getHomeDBManager();

  addAdminEndpoints(app, admin, db, publisher);

  app.get("/twake/health", (_req, res) => {
    res.json({ ok: true });
  });

  // A person of the Workplace, made before she ever opens Grist, and known by her sub and instance after
  app.post("/twake/users/", ...admin, expressWrap(async (req, res) => {
    const email = requiredString(req.body, "email");
    const sub = requiredString(req.body, "sub");
    const before = await db().getExistingUserByLogin(email);
    const extra = {
      ...before?.options?.ssoExtraInfo,
      sub,
      ...(typeof req.body.workplace_fqdn === "string" ? { workplaceFqdn: req.body.workplace_fqdn } : {}),
      ...(typeof req.body.organization_id === "string" ? { organizationId: req.body.organization_id } : {}),
    };
    const name = typeof req.body.name === "string" && req.body.name ? req.body.name : before?.name || email;
    const user = await db().getUserByLoginWithRetry(email, { profile: { email, name, extra } });
    res.status(before ? 200 : 201).json({ id: user.id, created: !before });
  }));

  // "Create > Grist" in a folder of Drive: a document in the Home workspace of
  // the person, whose pointer goes in that folder
  app.get("/twake/new", userId, expressWrap(async (req, res) => {
    const mreq = req as RequestWithLogin;
    if (!mreq.userId || mreq.userId === db().getAnonymousUserId()) {
      const next = new URL(req.originalUrl, gristServer.getHomeUrl(req));
      return res.redirect(await gristServer.getSigninUrl(req, { nextUrl: next }));
    }
    const placement = parsePlacement(req.query.instance, req.query.dir_id);
    if (!placement) { throw new ApiError("instance and dir_id are required", 400); }
    const email = mreq.user?.loginEmail;
    const user = email ? await db().getUserByLogin(email) : null;
    if (!user?.personalOrg) { throw new ApiError("no personal site", 403); }
    const scope = { userId: mreq.userId };
    const workspaces = db().unwrapQueryResult(await db().getOrgWorkspaces(scope, user.personalOrg.id));
    const home = workspaces.find((ws) => !ws.removedAt);
    if (!home) { throw new ApiError("no workspace in the personal site", 403); }
    const doc = db().unwrapQueryResult(await db().addDocument(scope, home.id, { name: NEW_DOCUMENT_NAME }));
    // The proof that this creation asked for a pointer in that folder: the grant of a shared drive takes it
    const proof = randomBytes(32).toString("base64url");
    await keepCreationProof(db(), doc.id, proof);
    const creator = user.options?.ssoExtraInfo?.sub;
    await publisher.publish(makeEvent(EVENT_TYPES.documentCreated,
      { id: doc.id, title: doc.name, ...(creator ? { creator } : {}), placement: { ...placement, proof } },
      { id: randomUUID(), now: new Date(), actor: creator }))
      .catch((err) => log.warn(`twake: created event of ${doc.id} not published: ${err.message}`));
    res.redirect(await gristServer.getResourceUrl(doc));
  }));
}
