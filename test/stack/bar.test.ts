import assert from "node:assert/strict";
import { test } from "node:test";

import { Browser, GRIST, INSTANCE } from "./helpers.ts";

test("the session gives the id token of the SSO and the workplace of the person signed in", async () => {
  const alice = new Browser();
  await alice.login(`${GRIST}/`, "alice");
  const res = await alice.request(`${GRIST}/twake-ui/api/session`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.sub, "alice");
  assert.equal(body.workplace_fqdn, INSTANCE("alice"));
  const claims = JSON.parse(Buffer.from(body.id_token.split(".")[1], "base64url").toString());
  assert.equal(claims.azp, "grist");
  assert.ok(claims.sid, "a sid, which token_exchange needs");
});

test("nobody signed in: no id token", async () => {
  assert.equal((await fetch(`${GRIST}/twake-ui/api/session`)).status, 401);
});

test("the script of the Twake bar is served, and Grist loads it on its pages", async () => {
  const script = await fetch(`${GRIST}/twake-ui/static/bar.js`);
  assert.equal(script.status, 200);
  assert.ok((await script.text()).length > 1000);
  const alice = new Browser();
  await alice.login(`${GRIST}/`, "alice");
  const page = await alice.go(`${GRIST}/o/docs/`);
  assert.match(await page.res.text(), /<script src="\/twake-ui\/static\/bar\.js"/);
});
