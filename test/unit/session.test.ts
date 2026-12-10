import assert from "node:assert/strict";
import { test } from "node:test";

import { idTokenExpiry, sessionReply } from "../../ext/app/server/lib/twake/session.ts";

const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const alice = { sub: "alice", workplaceFqdn: "alice.example:4680" };

test("the expiry of an id token, or null", () => {
  assert.equal(idTokenExpiry(token({ exp: 1000 })), 1000);
  assert.equal(idTokenExpiry("not a token"), null);
  assert.equal(idTokenExpiry(undefined), null);
});

test("an id token with life in it is given, with the workplace of the person", () => {
  assert.deepEqual(sessionReply(token({ exp: 2000 }), alice, 1000, "alice@example.com"), {
    status: 200,
    body: { sub: "alice", email: "alice@example.com", id_token: token({ exp: 2000 }), workplace_fqdn: "alice.example:4680" },
  });
});

test("an id token about to expire, or none, asks for a new sign in", () => {
  assert.deepEqual(sessionReply(token({ exp: 1100 }), alice, 1000), { status: 401, body: { refresh: true } });
  assert.deepEqual(sessionReply(undefined, alice, 1000), { status: 401, body: { refresh: true } });
});

test("a person without a workplace is not on the platform", () => {
  assert.equal(sessionReply(token({ exp: 2000 }), { sub: "x" }, 1000).status, 404);
});
