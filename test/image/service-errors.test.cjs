const assert = require("node:assert/strict");
const { once } = require("node:events");
const { test } = require("node:test");

const express = require("express");
const { QueryFailedError } = require("typeorm");
const { FlexServer } = require("app/server/lib/FlexServer");
const { addTwakeEndpoints } = require("app/server/lib/twake/endpoints");

test("a failed removal is retryable, but invalid input is still refused", async (t) => {
  const app = express();
  const db = { connection: { transaction: async () => {
    throw new QueryFailedError("SELECT 1", [], new Error("database unavailable"));
  } } };
  const token = process.env.TWAKE_ADMIN_TOKEN;
  t.after(() => {
    if (token === undefined) { delete process.env.TWAKE_ADMIN_TOKEN; }
    else { process.env.TWAKE_ADMIN_TOKEN = token; }
  });
  process.env.TWAKE_ADMIN_TOKEN = "test-token";
  addTwakeEndpoints({ getHomeDBManager: () => db, getUserIdMiddleware: () => (_req, _res, next) => next() }, app, {});
  FlexServer.prototype.finalizeEndpoints.call({
    app,
    addApiErrorHandlers() {},
    _sendAppPage: (_req, res, { status }) => res.sendStatus(status),
  });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, "listening");
  const remove = (body) => fetch(`http://127.0.0.1:${server.address().port}/twake-service/grants/members/`, {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const refusal = await remove({});
  assert.equal(refusal.status, 400);
  await refusal.text();
  const failed = await remove({
    source_kind: "shared_drive", source_id: "drive", remove: [{ email: "member@example.com" }],
    at: "2027-01-01T00:00:00Z",
  });
  assert.equal(failed.status, 500);
  assert.match(failed.headers.get("content-type"), /^application\/json\b/);
  await failed.text();
});
