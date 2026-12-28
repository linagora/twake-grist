import { ApiError } from "app/common/ApiError";
import { expressWrap } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import { addAdminEndpoints } from "app/server/lib/twake/admin";
import { addBrowserEndpoints } from "app/server/lib/twake/browser";
import { addDriveEndpoints } from "app/server/lib/twake/drives";
import { syncInstance } from "app/server/lib/twake/grants";
import { Publisher } from "app/server/lib/twake/publisher";
import { addSiteEndpoints, joinSite } from "app/server/lib/twake/sites";
import { asOfParam } from "app/server/lib/twake/store";

import { timingSafeEqual } from "crypto";
import * as express from "express";

/**
 * The routes of the side service bypass the rights of Grist: they take the
 * bearer token TWAKE_ADMIN_TOKEN, and are closed when it is not set.
 */
export function requireAdminToken(token: string | undefined): express.RequestHandler {
  const expected = token ? Buffer.from(`Bearer ${token}`) : null;
  return (req, res, next) => {
    // Grist serves every route under /o/<org>/ too, and rewrites req.url: an ingress that hides /twake-service/ sees only the path as sent
    if (!req.originalUrl.startsWith("/twake-service/")) {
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
  const db = () => gristServer.getHomeDBManager();

  addAdminEndpoints(gristServer, app, admin, db, publisher);

  app.get("/twake-service/health", (_req, res) => {
    res.json({ ok: true });
  });

  // A person of the Workplace, made before she ever opens Grist, and known by her sub and instance after
  app.post("/twake-service/users/", ...admin, expressWrap(async (req, res) => {
    const email = requiredString(req.body, "email");
    const sub = requiredString(req.body, "sub");
    // Dated by the event; without a date, at the epoch: she only joins a site that has no dated change about her
    const at = req.body.at === undefined ? new Date(0) : asOfParam(req.body.at);
    const before = await db().getExistingUserByLogin(email);
    const extra = {
      ...before?.options?.ssoExtraInfo,
      sub,
      ...(typeof req.body.workplace_fqdn === "string" ? { workplaceFqdn: req.body.workplace_fqdn } : {}),
      ...(typeof req.body.organization_id === "string" ? { organizationId: req.body.organization_id } : {}),
    };
    const name = typeof req.body.name === "string" && req.body.name ? req.body.name : before?.name || email;
    const user = await db().getUserByLoginWithRetry(email, { profile: { email, name, extra } });
    // A member of an organization joins its site, if it was made before her
    if (extra.organizationId) { await joinSite(db(), extra.organizationId, email, at); }
    // A drive may name her by her instance alone: the teams get her now that she is known on it
    if (extra.workplaceFqdn) { await syncInstance(db(), extra.workplaceFqdn); }
    res.status(before ? 200 : 201).json({ id: user.id, created: !before });
  }));

  // The members of a large organization are written in one call
  addSiteEndpoints(app, [requireAdminToken(process.env.TWAKE_ADMIN_TOKEN), express.json({ limit: "20mb" })], db);
  addDriveEndpoints(gristServer, app, admin);

  addBrowserEndpoints(gristServer, app, publisher);
}
