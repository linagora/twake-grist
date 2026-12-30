// Runs inside the built image, against its grist-core: the extension reads the session store behind `Sessions`, which
// grist-core does not expose as an interface, so an upgrade can move it
const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { test } = require("node:test");

const { initGristSessions } = require("app/server/lib/gristSessions");
const { renameInSessions } = require("app/server/lib/twake/openSessions");

const session = (email) => ({
  cookie: { expires: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString() },
  users: [{ profile: { email } }],
});

test("a change of e-mail renames the sessions in the store of this grist-core", async () => {
  const { sessions, sessionStore } = initGristSessions(
    mkdtempSync(join(tmpdir(), "sessions-")), { create: { sessionSecret: () => "test" } });
  try {
    // A sign-in keeps the case the SSO gives
    await sessionStore.setAsync("g-bob", session("Bob1@Example.com"));
    await sessionStore.setAsync("g-eve", session("eve@example.com"));
    await renameInSessions(sessions, "bob1@example.com", "bob2@example.com");
    const emailOf = async (sid) => (await sessionStore.getAsync(sid)).users[0].profile.email;
    assert.deepEqual([await emailOf("g-bob"), await emailOf("g-eve")], ["bob2@example.com", "eve@example.com"]);
  } finally {
    await sessionStore.close();
  }
});

test("a grist-core that no longer gives the store is said, not passed over", async () => {
  await assert.rejects(renameInSessions({ clearCacheIfNeeded() {} }, "a@example.com", "b@example.com"),
    /grist-core no longer exposes the session store as Sessions\._sessionStore/);
});
