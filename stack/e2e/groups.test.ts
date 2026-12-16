/**
 * The stories of the groups of an organization (G1 to G8), played with Grist
 * on the stack: « Équipe RH » of acme, alice, bob and erin in it, frank out.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";

import { Browser, createFromDrive, GRIST } from "../../test/stack/helpers.ts";
import { eventually, pointerOf } from "./drive.ts";

const STACK = new URL("..", import.meta.url).pathname;
const ldap = (method: string, path: string, body?: unknown) => {
  const out = execFileSync("python3", ["scripts/ldap-rest.py", method, path, ...(body ? [JSON.stringify(body)] : [])],
    { cwd: STACK, encoding: "utf8", env: { ...process.env, ...envOf() } });
  return out ? JSON.parse(out) : null;
};
const envOf = () => Object.fromEntries(execFileSync("cat", [".env"], { cwd: STACK, encoding: "utf8" })
  .split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

const alice = new Browser();
const bob = new Browser();
const frank = new Browser();
let docId: string;
let groupId: string;
let grantId: string;
const json = { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" };
const reads = async (who: Browser) => (await who.request(`${GRIST}/o/docs/api/docs/${docId}`, { headers: json })).status;
const share = (who: Browser, body: unknown) =>
  who.request(`${GRIST}/twake-ui/api/documents/${docId}/grants`, { method: "POST", headers: json, body: JSON.stringify(body) });

before(async () => {
  await bob.login(`${GRIST}/`, "bob");
  await frank.login(`${GRIST}/`, "frank");
  docId = (await createFromDrive(alice, "alice", `groups-${Date.now()}`)).body!.id;
  const groups = ldap("GET", `/v1/organizations/acme/groups?search=${encodeURIComponent("Équipe RH")}`).groups;
  groupId = groups.find((g: any) => g.displayName === "Équipe RH").id;
  // The group as the stories start from it, whatever a run before left: alice, bob and erin, not frank
  const uids = ldap("GET", `/v1/organizations/acme/groups/${groupId}/members?limit=1000`).members.map((m: any) => m.uid);
  if (uids.includes("frank")) { ldap("DELETE", `/v1/organizations/acme/groups/${groupId}/members/frank`); }
  const missing = ["alice", "bob", "erin"].filter((u) => !uids.includes(u));
  if (missing.length) { ldap("POST", `/v1/organizations/acme/groups/${groupId}/members`, { usernames: missing }); }
});

test("G1: alice shares with « Équipe RH »: its members read the document and get its pointer", async () => {
  const res = await share(alice, { organization_id: "acme", external_id: groupId, name: "Équipe RH", role: "viewers" });
  assert.equal(res.status, 201);
  grantId = (await res.json()).id;
  await eventually(() => pointerOf("erin", docId));
  assert.equal(await reads(bob), 200);
  assert.equal(pointerOf("erin", docId)?.role, "reader");
  assert.equal(await reads(frank), 403);
});

test("only an owner shares with a group, and only with a group of her organization that exists", async () => {
  assert.equal((await share(bob, { organization_id: "acme", external_id: groupId, role: "viewers" })).status, 403);
  assert.equal((await share(alice, { organization_id: "beta", external_id: groupId, role: "viewers" })).status, 403);
  assert.equal((await share(alice, { organization_id: "acme", external_id: "no-such-group", role: "viewers" })).status, 400);
  // Changed or taken away from Grist itself only
  const url = `${GRIST}/twake-ui/api/documents/${docId}/grants/${grantId}`;
  const notFromGrist = { "content-type": "application/json", origin: GRIST };
  assert.equal((await alice.request(url, { method: "PATCH", headers: notFromGrist, body: JSON.stringify({ role: "editors" }) })).status, 403);
  assert.equal((await alice.request(url, { method: "DELETE", headers: notFromGrist })).status, 403);
});

test("the share dialog asks how many people a group of her organization holds, as the directory counts them", async () => {
  const count = (who: Browser, org: string, id: string) =>
    who.request(`${GRIST}/twake-ui/api/groups/${encodeURIComponent(org)}/${encodeURIComponent(id)}/member-count`, { headers: json });
  const inDirectory = ldap("GET", `/v1/organizations/acme/groups/${groupId}/members?limit=1&page=1`).pagination.total;
  const res = await count(alice, "acme", groupId);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { member_count: inDirectory });
  // Not a group of her organization: the directory of another one is not hers to read
  assert.equal((await count(alice, "beta", groupId)).status, 403);
  assert.equal((await count(alice, "acme", "no-such-group")).status, 404);
  assert.equal((await new Browser().request(`${GRIST}/twake-ui/api/groups/acme/${groupId}/member-count`)).status, 401);
});

test("the accesses give a group by its number of members, not by who they are", async () => {
  const accesses = await (await bob.request(`${GRIST}/twake-ui/api/documents/${docId}/accesses`)).json();
  const group = accesses.twake_grants.find((g: any) => g.id === grantId);
  assert.deepEqual(group.members, []);
  assert.equal(group.member_count, 3);
});

test("G2/G3: frank joins the group in the directory and gets the document; erin leaves and loses it", async () => {
  ldap("POST", `/v1/organizations/acme/groups/${groupId}/members`, { usernames: ["frank"] });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && (await reads(frank)) !== 200) { await new Promise((r) => setTimeout(r, 500)); }
  assert.equal(await reads(frank), 200);
  await eventually(() => pointerOf("frank", docId));
  ldap("DELETE", `/v1/organizations/acme/groups/${groupId}/members/erin`);
  await eventually(() => pointerOf("erin", docId) === undefined, 20000);
});

test("G6/G7: alice makes the group editors, then takes it away: its members lose the document", async () => {
  const patched = await alice.request(`${GRIST}/twake-ui/api/documents/${docId}/grants/${grantId}`,
    { method: "PATCH", headers: json, body: JSON.stringify({ role: "editors" }) });
  assert.equal(patched.status, 200);
  await eventually(() => pointerOf("bob", docId)?.role === "editor");
  const removed = await alice.request(`${GRIST}/twake-ui/api/documents/${docId}/grants/${grantId}`, { method: "DELETE", headers: json });
  assert.equal(removed.status, 204);
  await eventually(() => pointerOf("bob", docId) === undefined && pointerOf("frank", docId) === undefined, 20000);
  assert.equal(await reads(bob), 403);
});

test("G8: the administrator deletes a group: its members lose the document, its line leaves the share dialog", async () => {
  // A group of this run alone: « Équipe RH » stays for the other stories
  const sales = ldap("POST", "/v1/organizations/acme/groups", { name: `Ventes ${Date.now().toString(36)}` }).id;
  ldap("POST", `/v1/organizations/acme/groups/${sales}/members`, { usernames: ["bob"] });
  // The side service knows the group once ldap-rest has published it
  let res = await share(alice, { organization_id: "acme", external_id: sales, name: "Ventes", role: "viewers" });
  for (let i = 0; i < 20 && res.status !== 201; i++) {
    await new Promise((r) => setTimeout(r, 500));
    res = await share(alice, { organization_id: "acme", external_id: sales, name: "Ventes", role: "viewers" });
  }
  assert.equal(res.status, 201);
  const salesGrant = (await res.json()).id;
  await eventually(() => pointerOf("bob", docId));
  assert.equal(await reads(bob), 200);
  ldap("DELETE", `/v1/organizations/acme/groups/${sales}`);
  await eventually(() => pointerOf("bob", docId) === undefined, 20000);
  assert.equal(await reads(bob), 403);
  const accesses = await (await alice.request(`${GRIST}/twake-ui/api/documents/${docId}/accesses`)).json();
  assert.ok(!accesses.twake_grants.some((g: any) => g.id === salesGrant));
});
