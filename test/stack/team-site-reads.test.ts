import assert from "node:assert/strict";
import { before, test } from "node:test";

import { ADMIN, Browser, GRIST } from "./helpers.ts";

const alice = new Browser();
const bob = new Browser();
let docId: string;
// Where only the service makes team sites (GRIST_ORG_CREATION_ANYONE=false), a person cannot make this fixture
let skipped: string | undefined;

const asGrist = { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" };
const api = async (who: Browser, method: string, path: string, body?: unknown) => {
  const res = await who.request(`${GRIST}${path}`, { method, headers: asGrist, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// A document in a workspace of a team site, owned by alice, which bob edits: the merged site of Grist leaves it out
before(async () => {
  await alice.login(`${GRIST}/`, "alice");
  await bob.login(`${GRIST}/`, "bob");
  const org = await api(alice, "POST", "/api/orgs", { name: "Reads", domain: `reads-${Date.now().toString(36)}` });
  if (org.status === 403) { skipped = "a person may not make a team site here"; return; }
  assert.equal(org.status, 200, JSON.stringify(org.body));
  const ws = await api(alice, "POST", `/api/orgs/${org.body}/workspaces`, { name: "alice" });
  const doc = await api(alice, "POST", `/api/workspaces/${ws.body}/docs`, { name: "Team document" });
  docId = doc.body;
  const shared = await api(alice, "PATCH", `/api/docs/${docId}/access`,
    { delta: { users: { "bob@grist-drive.test": "editors" } } });
  assert.equal(shared.status, 200);
});

test("the entry points of a person hold the documents of her team sites", async (t) => {
  if (skipped) { return t.skip(skipped); }
  const { body } = await admin("POST", "/entry-points/", { people: ["alice@grist-drive.test", "bob@grist-drive.test"] });
  const entry = (who: string) => body.results[who].entry_points.find((e: any) => e.id === docId);
  assert.equal(entry("alice@grist-drive.test")?.role, "owner");
  assert.equal(entry("bob@grist-drive.test")?.role, "editor");
});

test("a document of a team site is described, with its owner", async (t) => {
  if (skipped) { return t.skip(skipped); }
  const { status, body } = await admin("GET", `/documents/${docId}/`);
  assert.equal(status, 200);
  assert.deepEqual(body.owners.map((o: any) => o.email), ["alice@grist-drive.test"]);
});
