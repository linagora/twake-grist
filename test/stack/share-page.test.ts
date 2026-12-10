import assert from "node:assert/strict";
import { test } from "node:test";

import { GRIST } from "./helpers.ts";

test("the share page may be framed by the hosts next to Grist only, and loads its script", async () => {
  const res = await fetch(`${GRIST}/twake-ui/share/?intent=x`);
  assert.equal(res.status, 200);
  const grist = new URL(GRIST);
  const parent = grist.hostname.split(".").slice(1).join(".");
  assert.equal(res.headers.get("content-security-policy"), `frame-ancestors ${grist.protocol}//*.${parent}:*`);
  assert.match(await res.text(), /<script src="\/twake-ui\/static\/share\.js"><\/script>/);
  assert.equal((await fetch(`${GRIST}/twake-ui/static/share.js`)).status, 200);
});
