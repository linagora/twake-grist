import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ADMIN, GRIST, INSTANCE } from "./helpers.ts";

const accounts = [
  { uid: "nora", organization_id: "acme" },
  { uid: "nils", organization_id: "acme\u0000" },
  { uid: "noor", organization_id: "acme\ud800" },
].map(({ uid, organization_id }) =>
  ({ email: `${uid}@example.net`, sub: `sub-${uid}`, workplace_fqdn: INSTANCE(uid), organization_id }));

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const make = async (account: (typeof accounts)[number]) =>
  assert.ok([200, 201].includes((await admin("POST", "/users/", account)).status));

before(async () => {
  for (const account of accounts) { await make(account); }
});
after(async () => {
  for (const account of accounts) { await make({ ...account, organization_id: "acme" }); }
});

test("the options of an account are read without failing, by sub, e-mail and instance", async () => {
  const { status, body } = await admin("POST", "/entry-points/", {
    people: accounts.flatMap((a) => [a.sub, a.email]), instances: accounts.map((a) => a.workplace_fqdn),
  });
  assert.equal(status, 200);
  for (const a of accounts) {
    for (const key of [a.sub, a.email, a.workplace_fqdn]) {
      assert.equal(body.results[key].workplace_fqdn, a.workplace_fqdn, key);
    }
  }
});

test("the options of an account are read without failing, in the list of people", async () => {
  const { status, body } = await admin("GET", "/users/");
  assert.equal(status, 200);
  for (const { email, sub, workplace_fqdn } of accounts) {
    assert.deepEqual(body.results.find((p: any) => p.email === email), { sub, email, workplace_fqdn });
  }
});
