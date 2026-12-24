/**
 * The stories of the spec of Docs in Drive, played with Grist on the stack:
 * Grist, its extension, the side service and cozy-stack together. Their ids are
 * those of the spec (C1, P1, R1…).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST } from "../../test/stack/helpers.ts";
import { cozy, eventually, INSTANCE, pointerOf, pointers } from "./drive.ts";

const STACK = new URL("..", import.meta.url).pathname;
// Titles of their own: the stack suffixes a name already taken in a folder, "A (2)", and runs add up
const RUN = Date.now().toString(36);
const A = `Budget ${RUN}`;
const B = `Plan ${RUN}`;
const alice = new Browser();
const bob = new Browser();
let docId: string;
let rootFolderOfAlice: string;

const gristApi = (who: Browser, method: string, path: string, body?: unknown) => who.request(`${GRIST}/o/docs/api${path}`, {
  method,
  headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

before(async () => {
  await bob.login(`${GRIST}/`, "bob");
  const folder = cozy("alice", "POST", `/files/io.cozy.files.root-dir?Type=directory&Name=Stories-${Date.now()}`);
  rootFolderOfAlice = folder.data.id;
  const { body } = await createFromDrive(alice, "alice", rootFolderOfAlice);
  docId = body!.id;
});

test("C1: created from a folder of Drive, the pointer is in that folder, alice owner", async () => {
  const p = await eventually(() => pointerOf("alice", docId));
  assert.equal(p.dirId, rootFolderOfAlice);
  assert.equal(p.role, "owner");
  assert.equal(p.name, "Untitled document.grist");
});

test("P1: shared with bob in Grist, his pointer appears in his Grist folder", async () => {
  assert.equal((await gristApi(alice, "PATCH", `/docs/${docId}/access`, { delta: { users: { "bob@grist-drive.test": "editors" } } })).status, 200);
  const p = await eventually(() => pointerOf("bob", docId));
  assert.equal(p.role, "editor");
  const folder = cozy("bob", "GET", `/files/${p.dirId}`);
  assert.equal(folder.data.attributes.name, "Grist");
});

test("R1: renamed in Grist, every pointer takes the title", async () => {
  assert.equal((await gristApi(alice, "PATCH", `/docs/${docId}`, { name: A })).status, 200);
  await eventually(() => pointerOf("alice", docId)?.name === `${A}.grist`);
  await eventually(() => pointerOf("bob", docId)?.name === `${A}.grist`);
});

test("R2 with Grist's rule: bob, editor, renames his pointer in Drive: refused, the name comes back", async () => {
  const p = pointerOf("bob", docId)!;
  cozy("bob", "PATCH", `/files/${p.id}`, { data: { type: "io.cozy.files", id: p.id, attributes: { name: "Mine.grist" } } });
  await eventually(() => pointerOf("bob", docId)?.name === `${A}.grist`);
});

test("R2: alice, owner, renames her pointer in Drive: the title changes in Grist and for bob", async () => {
  const p = pointerOf("alice", docId)!;
  cozy("alice", "PATCH", `/files/${p.id}`, { data: { type: "io.cozy.files", id: p.id, attributes: { name: `${B}.grist` } } });
  await eventually(() => pointerOf("bob", docId)?.name === `${B}.grist`);
  const doc = await (await gristApi(alice, "GET", `/docs/${docId}`)).json();
  assert.equal(doc.name, B);
});

test("T1/T2: alice puts her pointer in the trash of Drive: the document goes to the trash of Grist, bob's pointer goes; restored, it comes back", async () => {
  const p = pointerOf("alice", docId)!;
  cozy("alice", "DELETE", `/files/${p.id}`);
  await eventually(() => pointerOf("bob", docId) === undefined);
  const removed = await (await fetch(`${GRIST}/twake-service/documents/${docId}/`, { headers: ADMIN })).json();
  assert.equal(removed.deleted, true, "the document is in the trash of Grist");
  assert.equal(pointerOf("alice", docId)?.trashed, true, "alice's pointer stays in her trash");
  cozy("alice", "POST", `/files/trash/${p.id}`);
  await eventually(() => pointerOf("bob", docId)?.trashed === false);
});

test("P7: alice takes bob's access back in Grist: his pointer goes", async () => {
  assert.equal((await gristApi(alice, "PATCH", `/docs/${docId}/access`, { delta: { users: { "bob@grist-drive.test": null } } })).status, 200);
  await eventually(() => pointerOf("bob", docId) === undefined);
  assert.ok(pointerOf("alice", docId));
});

test("O1/O3: the open route of the manifest opens the document for bob, who has it, and not for dave, who has not", async () => {
  assert.equal((await gristApi(alice, "PATCH", `/docs/${docId}/access`, { delta: { users: { "bob@grist-drive.test": "viewers" } } })).status, 200);
  await eventually(() => pointerOf("bob", docId));
  const forBob = await bob.go(`${GRIST}/twake/open/${docId}`);
  assert.equal(forBob.res.status, 200);
  const bobApi = await bob.request(`${GRIST}/o/docs/api/docs/${docId}`, { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } });
  assert.equal(bobApi.status, 200, "bob reads the document through the API");
  const dave = new Browser();
  await dave.login(`${GRIST}/`, "dave");
  const page = await dave.go(`${GRIST}/twake/open/${docId}`);
  const api = await dave.request(`${GRIST}/o/docs/api/docs/${docId}`, { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } });
  assert.notEqual(api.status, 200, `dave reads the document through the API (page ${page.res.status})`);
});

test("F4: the night pass puts back a pointer removed by hand", async () => {
  const p = pointerOf("bob", docId)!;
  cozy("bob", "DELETE", `/files/${p.id}`);
  cozy("bob", "DELETE", `/files/trash/${p.id}`);
  assert.equal(pointerOf("bob", docId), undefined);
  execFileSync("docker", ["compose", "run", "--rm", "-e", "RESYNC_ONCE=true", "side-service"], { cwd: STACK, stdio: "ignore" });
  await eventually(() => pointerOf("bob", docId));
});

test("C4: alice creates a document in Grist itself: its pointer lands in her Grist folder", async () => {
  const orgs = await (await gristApi(alice, "GET", "/orgs")).json();
  const personal = orgs.find((o: any) => o.owner && o.access === "owners");
  const workspaces = await (await gristApi(alice, "GET", `/orgs/${personal.id}/workspaces`)).json();
  const created = await gristApi(alice, "POST", `/workspaces/${workspaces[0].id}/docs`, { name: `C4 ${RUN}` });
  assert.equal(created.status, 200);
  const id = await created.json();
  const p = await eventually(() => pointerOf("alice", id));
  assert.equal(p.name, `C4 ${RUN}.grist`);
  assert.equal(p.role, "owner");
  assert.equal(cozy("alice", "GET", `/files/${p.dirId}`).data.attributes.name, "Grist");
});

test("M5: alice copies her pointer in Drive: the copy points to a new document of hers, the original stays", async () => {
  const p = pointerOf("alice", docId)!;
  const copyId = cozy("alice", "POST", `/files/${p.id}/copy`).data.id;
  const copy = await eventually(() => {
    const c = pointers("alice").find((x) => x.id === copyId);
    return c && c.externalId !== docId ? c : undefined;
  }, 30000);
  assert.equal(copy.role, "owner");
  const doc = await (await fetch(`${GRIST}/twake-service/documents/${copy.externalId}/`, { headers: ADMIN })).json();
  assert.deepEqual(doc.owners.map((o: any) => o.sub), ["alice"]);
  assert.ok(pointerOf("alice", docId), "the original pointer stays");
});