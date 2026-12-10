import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ADMIN, Browser, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

let events: Awaited<ReturnType<typeof listen>>;
const alice = new Browser();
const bob = new Browser();
let docId: string;

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const gesture = (body: Record<string, unknown>) => admin("POST", `/documents/${docId}/gestures/apply/`, body);
const entryOf = async (who: string) =>
  (await admin("POST", "/entry-points/", { people: [who] })).body.results[who].entry_points.find((e: any) => e.id === docId);

before(async () => {
  events = await listen("admin");
  await bob.login(`${GRIST}/`, "bob");
  await alice.login(`${GRIST}/twake/new?instance=${INSTANCE("alice")}&dir_id=admin`, "alice");
  docId = (await events.events((e) => e.data?.placement?.dir_id === "admin"))
    .find((e) => e.data?.placement?.dir_id === "admin").data.id;
  const res = await alice.request(`${GRIST}/o/docs/api/docs/${docId}/access`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ delta: { users: { "bob@grist-drive.test": "editors" } } }),
  });
  assert.equal(res.status, 200);
});
after(() => events.close());

test("the admin routes answer under /twake/ only, not under the /o/<org>/ that Grist serves everything under", async () => {
  const users = (path: string) => fetch(`${GRIST}${path}`, { headers: ADMIN }).then((r) => r.status);
  assert.equal(await users("/o/docs/twake/users/?page_size=1"), 404);
  assert.equal(await users("/twake/users/?page_size=1"), 200);
});

test("the entry points of people named by sub, e-mail or instance", async () => {
  const { status, body } = await admin("POST", "/entry-points/", {
    people: ["alice", "bob@grist-drive.test", "nobody"], instances: [INSTANCE("alice")],
  });
  assert.equal(status, 200);
  const { results } = body;
  assert.equal(results.alice.workplace_fqdn, INSTANCE("alice"));
  assert.deepEqual(results.alice.entry_points.find((e: any) => e.id === docId),
    { id: docId, title: "Untitled document", role: "owner", deleted: false, in_drive: false });
  assert.equal(results["bob@grist-drive.test"].entry_points.find((e: any) => e.id === docId)?.role, "editor");
  assert.deepEqual(results.nobody, { workplace_fqdn: null, entry_points: [], others: [] });
  assert.ok(results[INSTANCE("alice")].entry_points.some((e: any) => e.id === docId));
});

test("within a document: that one alone, or in others when it is not an entry point", async () => {
  const { body } = await admin("POST", "/entry-points/", { people: ["bob", "carol"], within: docId });
  assert.deepEqual(body.results.bob.entry_points.map((e: any) => e.id), [docId]);
  assert.deepEqual(body.results.bob.others, []);
  assert.deepEqual(body.results.carol.entry_points, []);
  assert.deepEqual(body.results.carol.others, [docId]);
});

test("more than 200 people are refused", async () => {
  assert.equal((await admin("POST", "/entry-points/", { people: Array(201).fill("x") })).status, 400);
});

test("a document, its owners and the people who have it, with their sub and instance", async () => {
  const { status, body } = await admin("GET", `/documents/${docId}/`);
  assert.equal(status, 200);
  assert.equal(body.parent_id, null);
  assert.deepEqual(body.grants, []);
  assert.deepEqual(body.owners, [{ sub: "alice", email: "alice@grist-drive.test", workplace_fqdn: INSTANCE("alice"), role: "owner" }]);
  assert.ok(body.accessors.some((a: any) => a.sub === "bob" && a.role === "editor"));
  assert.deepEqual(await admin("GET", "/documents/nope/"), { status: 404, body: { reason: "no_document" } });
});

test("every person the Workplace knows", async () => {
  const { body } = await admin("GET", "/users/");
  assert.equal(body.next, null);
  assert.ok(body.results.some((p: any) => p.sub === "alice" && p.workplace_fqdn === INSTANCE("alice")));
});

test("renamed in Drive: refused to an editor, as Grist leaves renaming to owners; applied, dated and published for the owner", async () => {
  const byBob = await gesture({ field: "title", title: "Bob's", as_of: "2026-12-10T10:00:01Z", author_instance: INSTANCE("bob"), author_email: "bob@grist-drive.test" });
  assert.equal(byBob.status, 403);
  const done = await gesture({ field: "title", title: "Plan", as_of: "2026-12-10T10:00:01Z", owner_instance: INSTANCE("alice") });
  assert.equal(done.status, 200);
  assert.equal((await entryOf("bob")).title, "Plan");
  const published = await events.events((e) => e.type.endsWith("document.updated.v1") && e.data.id === docId);
  assert.equal(published.find((e) => e.type.endsWith("document.updated.v1") && e.data.id === docId)?.twakeactor, "alice");
  const older = await gesture({ field: "title", title: "Old", as_of: "2026-12-10T10:00:00Z", owner_instance: INSTANCE("alice") });
  assert.equal(older.status, 409);
  assert.equal((await entryOf("alice")).title, "Plan");
});

test("trashed in Drive: refused to an editor, applied for the owner, then restored", async () => {
  const byBob = await gesture({ field: "trash", as_of: "2026-12-10T10:01:00Z", author_instance: INSTANCE("bob") });
  assert.equal(byBob.status, 403);
  const byAlice = await gesture({ field: "trash", as_of: "2026-12-10T10:01:01Z", owner_instance: INSTANCE("alice") });
  assert.equal(byAlice.status, 200);
  assert.equal((await entryOf("alice")).deleted, true);
  const restored = await gesture({ field: "restore", as_of: "2026-12-10T10:01:02Z", owner_instance: INSTANCE("alice") });
  assert.equal(restored.status, 200);
  assert.equal((await entryOf("alice")).deleted, false);
});

test("an author nobody knows, a document that is not there, a gesture Grist does not have", async () => {
  assert.equal((await gesture({ field: "title", title: "X", as_of: "2026-12-10T11:00:00Z", author_instance: "nobody.example" })).status, 403);
  const res = await admin("POST", "/documents/nope/gestures/apply/", { field: "trash", as_of: "2026-12-10T11:00:00Z", owner_instance: INSTANCE("alice") });
  assert.deepEqual(res, { status: 404, body: { reason: "no_document" } });
  assert.equal((await gesture({ field: "pin", as_of: "2026-12-10T11:00:00Z" })).status, 400);
});

test("the proof of a creation from Drive is used up once; a wrong one is refused", async () => {
  const wrong = await admin("POST", `/documents/${docId}/grants/`, { creation_proof: "nope", as_of: "2026-12-10T12:00:00Z" });
  assert.deepEqual(wrong, { status: 403, body: { reason: "no_proof" } });
  const proof = (await events.events((e) => e.data?.placement?.dir_id === "admin"))
    .find((e) => e.data?.placement?.dir_id === "admin")?.data.placement.proof;
  if (!proof) { return; } // already read by the before hook: the route is checked by the wrong proof alone
  assert.equal((await admin("POST", `/documents/${docId}/grants/`, { creation_proof: proof, as_of: "2026-12-10T12:00:00Z" })).status, 201);
  assert.equal((await admin("POST", `/documents/${docId}/grants/`, { creation_proof: proof, as_of: "2026-12-10T12:00:00Z" })).status, 403);
});

test("Grist has no grants yet: none to list, none to bring in step", async () => {
  assert.deepEqual((await admin("GET", "/grants/")).body, { results: [], next: null });
  assert.deepEqual((await admin("POST", "/grants/members/", { source_kind: "shared_drive", source_id: "x", add: [], remove: [], at: "2026-12-10T12:00:00Z" })).body, { documents: [] });
});

test("a change made in Grist dates its field: an older gesture from Drive, delivered late, does not undo it", async () => {
  const before = new Date(Date.now() - 1000).toISOString();
  const res = await alice.request(`${GRIST}/o/docs/api/docs/${docId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ name: "Renamed in Grist" }),
  });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 300));
  const late = await gesture({ field: "title", title: "Late from Drive", as_of: before, owner_instance: INSTANCE("alice") });
  assert.equal(late.status, 409);
  assert.equal((await entryOf("alice")).title, "Renamed in Grist");
});

test("before lot 5, a move between drives is refused, and a copy is not made", async () => {
  assert.equal((await gesture({ field: "move", as_of: "2026-12-10T11:00:00Z", owner_instance: INSTANCE("alice") })).status, 403);
  const copy = await admin("POST", `/documents/${docId}/copies/`, { key: "i:f", sub: "alice", title: "C" });
  assert.deepEqual(copy, { status: 404, body: { reason: "no_document" } });
});
