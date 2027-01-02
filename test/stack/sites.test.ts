import assert from "node:assert/strict";
import { after, test } from "node:test";

import { ADMIN, Browser, env, GRIST, INSTANCE } from "./helpers.ts";

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// A fresh organization per run: the sites stay in the base of the stack
const organization = `sites.${Date.now().toString(36)}.example`;
const site = (path = "") => `/sites/${encodeURIComponent(organization)}/${path}`;
// A departure disables the account in the whole of Grist: people who sign in elsewhere in the tests are kept for that
const ALICE = `ann.${Date.now().toString(36)}@grist-drive.test`;
const BOB = `ben.${Date.now().toString(36)}@grist-drive.test`;
const SIGNED_IN = "alice@grist-drive.test";
const now = () => new Date().toISOString();
// Back in the site, she is enabled again for the suites after this one
after(async () => { await admin("POST", site("members/"), { add: [SIGNED_IN], at: now() }); });

test("the site of an organization is made once, then renamed", async () => {
  const made = await admin("PUT", site(), { name: "Sites" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.domain, organization.replace(/\./g, "-"));
  const again = await admin("PUT", site(), { name: "Sites renamed" });
  assert.equal(again.status, 200);
  assert.equal(again.body.org_id, made.body.org_id);
});

test("the members of a site are written whole, and change by who joins and who leaves", async () => {
  assert.equal((await admin("PUT", site("members/"), { members: [ALICE, BOB.toUpperCase()], as_of: now() })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, [ALICE, BOB]);
  // Played again, it changes nothing
  assert.deepEqual((await admin("PUT", site("members/"), { members: [BOB, ALICE], as_of: now() })).body, { added: 0, removed: 0 });
  assert.equal((await admin("POST", site("members/"), { remove: [BOB], at: now() })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, [ALICE]);
  assert.equal((await admin("POST", site("members/"), { add: [BOB], at: now() })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, [ALICE, BOB]);
});

test("a change older than the last one about a person is ignored", async () => {
  const past = "2020-01-01T00:00:00.000Z";
  assert.equal((await admin("POST", site("members/"), { remove: [BOB], at: past })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, [ALICE, BOB]);
  assert.deepEqual((await admin("PUT", site("members/"), { members: [ALICE], as_of: past })).body, { added: 0, removed: 0 });
  assert.equal((await admin("POST", site("members/"), { remove: [BOB], at: now() })).status, 200);
  assert.equal((await admin("POST", site("members/"), { add: [BOB], at: past })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, [ALICE]);
  assert.equal((await admin("POST", site("members/"), { add: [BOB], at: now() })).status, 200);
});

test("a date in the future, or an empty list that would empty the site, is refused", async () => {
  const later = new Date(Date.now() + 60 * 60_000).toISOString();
  assert.equal((await admin("POST", site("members/"), { remove: [BOB], at: later })).status, 400);
  assert.equal((await admin("PUT", site("members/"), { members: [ALICE], as_of: later })).status, 400);
  assert.equal((await admin("PUT", site("members/"), { members: [], as_of: now() })).status, 400);
  assert.deepEqual((await admin("GET", site())).body.members, [ALICE, BOB]);
});

test("a departure before the site is made keeps its date", async () => {
  const early = `early.${Date.now().toString(36)}.example`;
  const path = (p = "") => `/sites/${encodeURIComponent(early)}/${p}`;
  const departed = await admin("POST", path("members/"), { remove: [BOB], at: now() });
  assert.deepEqual([departed.status, departed.body], [404, { reason: "no_site" }]);
  assert.equal((await admin("PUT", path(), { name: "Early" })).status, 201);
  assert.equal((await admin("POST", path("members/"), { add: [BOB], at: "2020-01-01T00:00:00.000Z" })).status, 200);
  assert.deepEqual((await admin("GET", path())).body.members, []);
});

test("a person made again after she left does not come back to the site, made later she does", async () => {
  const email = `dan.${Date.now().toString(36)}@grist-drive.test`;
  const left = now();
  assert.equal((await admin("POST", site("members/"), { remove: [email], at: left })).status, 200);
  const make = (at?: string) =>
    admin("POST", "/users/", { sub: email, email, workplace_fqdn: INSTANCE("dan"), organization_id: organization, at });
  assert.equal((await make()).status, 201);
  assert.equal((await make("2020-01-01T00:00:00.000Z")).status, 200);
  assert.ok(!(await admin("GET", site())).body.members.includes(email));
  assert.equal((await make(new Date(Date.now() + 60 * 60_000).toISOString())).status, 400);
  assert.equal((await make(new Date(Date.parse(left) + 1000).toISOString())).status, 200);
  assert.ok((await admin("GET", site())).body.members.includes(email));
});

test("a member sees the site among hers", async () => {
  assert.equal((await admin("POST", site("members/"), { add: [SIGNED_IN], at: now() })).status, 200);
  const alice = new Browser();
  await alice.login(`${GRIST}/`, "alice");
  const res = await alice.request(`${GRIST}/api/orgs`, { headers: { "x-requested-with": "XMLHttpRequest" } });
  const orgs: { domain: string }[] = await res.json();
  assert.ok(orgs.some((o) => o.domain === organization.replace(/\./g, "-")));
});

test("a person made with her organization joins its site", async () => {
  const email = `carol.${Date.now().toString(36)}@grist-drive.test`;
  const made = await fetch(`${GRIST}/twake-service/users/`, {
    method: "POST", headers: { ...ADMIN, "content-type": "application/json" },
    body: JSON.stringify({ sub: email, email, workplace_fqdn: INSTANCE("carol"), organization_id: organization }),
  });
  assert.equal(made.status, 201);
  assert.ok((await admin("GET", site())).body.members.includes(email));
});

test("an unknown organization has no site, and a bad list is refused", async () => {
  const unknown = await admin("GET", "/sites/nobody.example/");
  assert.deepEqual([unknown.status, unknown.body], [404, { reason: "no_site" }]);
  assert.equal((await admin("PUT", site("members/"), { members: ["not an e-mail"], as_of: now() })).status, 400);
  assert.equal((await admin("POST", site("members/"), { add: [ALICE] })).status, 400);
});

test("a deleted organization empties its site and keeps it; it comes back with the organization", async () => {
  assert.equal((await admin("DELETE", site())).status, 204);
  const gone = await admin("GET", site());
  assert.equal(gone.body.deleted, true);
  assert.deepEqual(gone.body.members, []);
  // Nobody joins a deleted site
  assert.equal((await admin("POST", site("members/"), { add: [ALICE], at: now() })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, []);
  // The whole list of a large organization fits in one call
  const many = Array.from({ length: 5000 }, (_, i) => `person.${i}@example.org`);
  assert.equal((await admin("PUT", site("members/"), { members: many, as_of: now() })).status, 200);
  const back = await admin("PUT", site(), { name: "Sites" });
  assert.equal(back.status, 200);
  assert.equal(back.body.deleted, false);
});

test("someone who left the organization does not come back to its site by opening a session", async () => {
  assert.equal((await admin("POST", site("members/"), { add: [SIGNED_IN], at: now() })).status, 200);
  assert.equal((await admin("POST", site("members/"), { remove: [SIGNED_IN], at: now() })).status, 200);
  const alice = new Browser();
  await alice.login(`${GRIST}/`, "alice");
  await alice.request(`${GRIST}/twake/api/session`);
  assert.ok(!(await admin("GET", site())).body.members.includes(SIGNED_IN));
});

test("the account of the installation stays the owner, even when the directory gives its e-mail", async () => {
  const owner = env.GRIST_DEFAULT_EMAIL ?? "admin@grist-drive.test";
  assert.equal((await admin("PUT", site("members/"), { members: [owner, BOB], as_of: now() })).status, 200);
  assert.deepEqual((await admin("GET", site())).body.members, [BOB]);
});
