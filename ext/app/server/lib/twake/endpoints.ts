import { ApiError } from "app/common/ApiError";
import { expressWrap, jsonErrorHandler } from "app/server/lib/expressWrap";
import { GristServer } from "app/server/lib/GristServer";
import log from "app/server/lib/log";
import { addAdminEndpoints } from "app/server/lib/twake/admin";
import { addBrowserEndpoints } from "app/server/lib/twake/browser";
import { addDriveEndpoints } from "app/server/lib/twake/drives";
import { bareInstance } from "app/server/lib/twake/events";
import { moveMemberRows, syncInstance } from "app/server/lib/twake/grants";
import { renameInSessions } from "app/server/lib/twake/openSessions";
import { Publisher } from "app/server/lib/twake/publisher";
import { addSiteEndpoints, joinSite } from "app/server/lib/twake/sites";
import { asOfParam, currentEmails, lockEmailChanges, recordEmailChange } from "app/server/lib/twake/store";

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
    const told = requiredString(req.body, "email");
    const sub = requiredString(req.body, "sub");
    // Dated by the event; without a date, at the epoch: she only joins a site that has no dated change about her
    const at = req.body.at === undefined ? new Date(0) : asOfParam(req.body.at);
    // A replay may name an e-mail she left: her account is at the current one
    const { email, before, user, extra } = await db().connection.transaction(async (m) => {
      await lockEmailChanges(m, true);
      const current = (await currentEmails(m, [told.toLowerCase()])).get(told.toLowerCase())!;
      const email = current === told.toLowerCase() ? told : current;
      const before = await db().getExistingUserByLogin(email, m);
      // Read through a former e-mail, the account is hers only on her instance. Not on the sub: Grist writes there the
      // one of the SSO at each sign-in, which need not be the identifier of the directory
      if (before && current !== told.toLowerCase()) {
        const known = before.options?.ssoExtraInfo?.workplaceFqdn;
        const given = req.body.workplace_fqdn;
        if (!known || typeof given !== "string" || bareInstance(given) !== bareInstance(known)) {
          log.warn(`twake: a creation at a former e-mail is not proven to be of account ${before.id}, refused`);
          throw new ApiError("This e-mail belongs to another person", 409);
        }
      }
      const extra = {
        ...before?.options?.ssoExtraInfo,
        sub,
        ...(typeof req.body.workplace_fqdn === "string" ? { workplaceFqdn: req.body.workplace_fqdn } : {}),
        ...(typeof req.body.organization_id === "string" ? { organizationId: req.body.organization_id } : {}),
      };
      const name = typeof req.body.name === "string" && req.body.name ? req.body.name : before?.name || email;
      // Inside the transaction a concurrent creation fails this call, that the side service plays again
      const user = await db().getUserByLogin(email, { manager: m, profile: { email, name, extra } });
      return { email, before, user, extra };
    });
    // A member of an organization joins its site, if it was made before her
    if (extra.organizationId) { await joinSite(db(), extra.organizationId, email, at); }
    // A drive may name her by her instance alone: the teams get her now that she is known on it
    if (extra.workplaceFqdn) { await syncInstance(db(), extra.workplaceFqdn); }
    res.status(before ? 200 : 201).json({ id: user.id, created: !before });
  }));

  // A person took another e-mail: her account and the member rows of the former one move to it. Two accounts, one on
  // each e-mail, are not merged
  app.post("/twake-service/users/email/", ...admin, expressWrap(async (req, res) => {
    const previous = requiredString(req.body, "previous_email").toLowerCase();
    const email = requiredString(req.body, "email").toLowerCase();
    const at = asOfParam(req.body.as_of);
    if (previous === email) { return res.json({ changed: false }); }
    const moved = await db().connection.transaction(async (m) => {
      await lockEmailChanges(m);
      if (!await recordEmailChange(m, previous, email, at)) { return null; }
      const current = (await currentEmails(m, [email])).get(email)!;
      const before = await db().getExistingUserByLogin(previous, m);
      const after = await db().getExistingUserByLogin(current, m);
      if (before && after && before.id !== after.id) { throw new ApiError("two accounts", 409); }
      if (before && !after) {
        await db().updateUserEmail(previous, current, m);
        // The core clears the name until the next sign-in: she keeps hers
        await m.query(`UPDATE users SET name = $2 WHERE id = $1`, [before.id, before.name]);
      }
      await moveMemberRows(db(), m, previous, current);
      await m.query(`UPDATE twake_drives SET owner_email = $2 WHERE lower(owner_email) = $1`, [previous, current]);
      // The date of the last change about her in each site, the later one when both e-mails have one
      await m.query(`INSERT INTO twake_site_members (organization_id, email, at)
          SELECT organization_id, $2, at FROM twake_site_members WHERE email = $1
        ON CONFLICT (organization_id, email) DO UPDATE SET at = GREATEST(twake_site_members.at, EXCLUDED.at)`,
      [previous, current]);
      await m.query(`DELETE FROM twake_site_members WHERE email = $1`, [previous]);
      return current;
    });
    if (moved) {
      // After the commit: a session store that fails does not undo the change, she signs in again. The error of an
      // unreadable session quotes it, so it is not logged
      await renameInSessions(gristServer.getSessions(), previous, moved).catch((err) => {
        const why = err instanceof SyntaxError ? "a session is not readable" : err.message;
        log.warn(`twake: the sessions keep the former e-mail after a change: ${why}`);
      });
    }
    res.json({ changed: !!moved });
  }));

  // The members of a large organization are written in one call
  addSiteEndpoints(app, [requireAdminToken(process.env.TWAKE_ADMIN_TOKEN), express.json({ limit: "20mb" })], db);
  addDriveEndpoints(gristServer, app, admin);
  app.use("/twake-service", jsonErrorHandler);

  addBrowserEndpoints(gristServer, app, publisher);
}
