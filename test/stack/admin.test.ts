import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

let events: Awaited<ReturnType<typeof listen>>;
const alice = new Browser();
const bob = new Browser();
let docId: string;

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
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
  await createFromDrive(alice, "alice", "admin");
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

test("the admin routes answer under /twake-service/ only, not under the /o/<org>/ that Grist serves everything under", async () => {
  const users = (path: string) => fetch(`${GRIST}${path}`, { headers: ADMIN }).then((r) => r.status);
  assert.equal(await users("/o/docs/twake-service/users/?page_size=1"), 404);
  assert.equal(await users("/twake-service/users/?page_size=1"), 200);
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
  // As a member of a drive, the stack names her by the URL of her instance
  const asMember = await gesture({ field: "title", title: "Plan B", as_of: "2026-12-10T10:00:02Z",
    author_instance: `http://${INSTANCE("alice")}`, author_email: "alice@grist-drive.test" });
  assert.equal(asMember.status, 200, JSON.stringify(asMember.body));
  assert.equal((await entryOf("alice")).title, "Plan B");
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
  // A side service uses the proof too, about 0.2 s after the creation: stop it for this test
  const fresh = (await createFromDrive(alice, "alice", "admin-proof")).body!.id;
  const proof = (await events.events((e) => e.data?.id === fresh && e.data?.placement))
    .find((e) => e.data?.id === fresh && e.data?.placement).data.placement.proof;
  const use = () => admin("POST", `/documents/${fresh}/grants/`, { creation_proof: proof, as_of: "2026-12-10T12:00:00Z" });
  assert.deepEqual(await use(), { status: 200, body: { applied: true } });
  assert.deepEqual(await use(), { status: 403, body: { reason: "no_proof" } });
});

test("a grant dated at the last move of the document or before is refused, like Docs", async () => {
  await createFromDrive(alice, "alice", "admin-moved");
  const data = (await events.events((e) => e.data?.placement?.dir_id === "admin-moved"))
    .find((e) => e.data?.placement?.dir_id === "admin-moved")!.data;
  const move = await admin("POST", `/documents/${data.id}/gestures/apply/`, {
    field: "move", as_of: "2026-12-10T12:00:00Z", author_instance: INSTANCE("alice"),
  });
  assert.equal(move.status, 200);
  const pose = (as_of: string) => admin("POST", `/documents/${data.id}/grants/`, {
    creation_proof: data.placement.proof, source_kind: "shared_drive", source_id: `moved-${Date.now()}`, as_of,
  });
  assert.equal((await pose("2026-12-10T11:00:00Z")).status, 409);
  assert.equal((await pose("2026-12-10T12:00:00Z")).status, 409);
  // Refused, the proof is not used up
  assert.equal((await pose("2026-12-10T13:00:00Z")).status, 201);
});

test("a source with no grant: no document to bring in step", async () => {
  const none = await admin("POST", "/grants/members/", { source_kind: "shared_drive", source_id: `none-${Date.now()}`, add: [], remove: [], at: "2026-12-10T12:00:00Z" });
  assert.deepEqual(none.body, { documents: [] });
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

test("M5/M6: a copy made in Drive is a new document of whoever copied, made once per key", async () => {
  const key = `${INSTANCE("alice")}:file-${Date.now()}`;
  const first = await admin("POST", `/documents/${docId}/copies/`, { key, owner_instance: INSTANCE("alice"), title: "Copy of Plan" });
  assert.equal(first.status, 201);
  assert.notEqual(first.body.id, docId);
  const again = await admin("POST", `/documents/${docId}/copies/`, { key, owner_instance: INSTANCE("alice"), title: "Copy of Plan" });
  assert.deepEqual(again.body, { id: first.body.id, created: false });
  const copy = (await admin("GET", `/documents/${first.body.id}/`)).body;
  assert.equal(copy.title, "Copy of Plan");
  assert.deepEqual(copy.owners.map((o: any) => o.sub), ["alice"]);
  assert.ok(!copy.accessors.some((a: any) => a.sub === "bob"), "the shares of the source do not follow");
  // M6: bob, an editor, copies it too: his own document
  const byBob = await admin("POST", `/documents/${docId}/copies/`, { key: `${key}-bob`, author_instance: INSTANCE("bob"), author_email: "bob@grist-drive.test", title: "Mine" });
  assert.equal(byBob.status, 201);
  assert.deepEqual((await admin("GET", `/documents/${byBob.body.id}/`)).body.owners.map((o: any) => o.sub), ["bob"]);
});

test("the key of a copy made in a shared drive gives the drive its grant on that copy, played again the same", async () => {
  const run = Date.now().toString(36);
  const key = `${INSTANCE("alice")}:file-drive-${run}`;
  const copy = (await admin("POST", `/documents/${docId}/copies/`, { key, owner_instance: INSTANCE("alice") })).body.id;
  const pose = (id: string, copyKey: string) => admin("POST", `/documents/${id}/grants/`, {
    copy_key: copyKey, source_kind: "shared_drive", source_id: `copy-${run}`, name: "Copies",
    owner_instance: INSTANCE("acme"), role: "editor", as_of: "2026-12-10T12:00:00Z",
  });
  assert.equal((await pose(copy, "nope")).status, 403);
  assert.equal((await pose(docId, key)).status, 403, "the key of a copy says nothing of its source");
  const first = await pose(copy, key);
  assert.equal(first.status, 201);
  assert.deepEqual(await pose(copy, key), { status: 200, body: first.body });
  // A copy moved before its grant arrives: the grant, older than the move, is refused
  const lateKey = `${key}-late`;
  const late = (await admin("POST", `/documents/${docId}/copies/`, { key: lateKey, owner_instance: INSTANCE("alice") })).body.id;
  const moved = await admin("POST", `/documents/${late}/gestures/apply/`, {
    field: "move", as_of: "2026-12-10T13:00:00Z", author_instance: INSTANCE("alice"),
  });
  assert.equal(moved.status, 200);
  assert.equal((await pose(late, lateKey)).status, 409);
});

test("a copy by someone a rule of the document keeps from reading all of it is refused, as Grist refuses her download", async () => {
  const guarded = (await createFromDrive(alice, "alice", "admin-acl")).body!.id;
  const asAlice = (path: string, method: string, body: unknown) => alice.request(`${GRIST}/o/docs/api/docs/${guarded}${path}`, {
    method, headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify(body),
  });
  assert.equal((await asAlice("/access", "PATCH", { delta: { users: { "bob@grist-drive.test": "editors" } } })).status, 200);
  assert.equal((await asAlice("/apply", "POST", [
    ["AddRecord", "_grist_ACLResources", -1, { tableId: "Table1", colIds: "*" }],
    ["AddRecord", "_grist_ACLRules", null, { resource: -1, aclFormula: "user.Access != OWNER", permissionsText: "-R" }],
  ])).status, 200);
  const byBob = await admin("POST", `/documents/${guarded}/copies/`, { key: `acl-${Date.now()}`, author_instance: INSTANCE("bob"), author_email: "bob@grist-drive.test", title: "Mine" });
  assert.equal(byBob.status, 403, JSON.stringify(byBob.body));
  const byAlice = await admin("POST", `/documents/${guarded}/copies/`, { key: `acl-a-${Date.now()}`, owner_instance: INSTANCE("alice"), title: "Mine" });
  assert.equal(byAlice.status, 201);
});

test("a copy of a document someone cannot read, or that is not there, is refused", async () => {
  const dave = await admin("POST", `/documents/${docId}/copies/`, { key: `k-${Date.now()}`, owner_instance: INSTANCE("dave") });
  assert.equal(dave.status, 403);
  assert.deepEqual(await admin("POST", "/documents/nope/copies/", { key: `k2-${Date.now()}`, owner_instance: INSTANCE("alice") }),
    { status: 404, body: { reason: "no_document" } });
});

test("S1/S12/S11: moves between drives, by the owner only, dated", async () => {
  const run = Date.now().toString(36);
  const [one, two] = [`move-one-${run}`, `move-two-${run}`];
  const ACME = INSTANCE("acme");
  const start = Date.now();
  const t = (s: number) => new Date(start + s * 1000).toISOString();
  const grantsOfDoc = async () => (await admin("GET", `/documents/${docId}/`)).body.grants.map((g: any) => g.source_id).sort();
  // S11: an editor may not take the document into a drive
  const byBob = await gesture({ field: "move", as_of: t(1), author_instance: INSTANCE("bob"), arrived: { source_id: one, owner_instance: ACME, name: "One" } });
  assert.equal(byBob.status, 403);
  // S1: the owner takes it in, with the members the stack read
  const into = await gesture({
    field: "move", as_of: t(2), owner_instance: INSTANCE("alice"),
    arrived: { source_id: one, owner_instance: ACME, name: "One", members: [{ email: "bob@grist-drive.test", read_only: true }], members_as_of: t(2) },
  });
  assert.equal(into.status, 200);
  assert.deepEqual(await grantsOfDoc(), [one]);
  const created = await events.events((e) => e.type.endsWith("grant.created.v1") && e.data.source_id === one);
  assert.ok(created.some((e) => e.type.endsWith("grant.created.v1") && e.data.source_id === one));
  // S12: from one drive to another, in the drive of an organization, where nobody acts
  const across = await gesture({ field: "move", as_of: t(3), left: one, arrived: { source_id: two, owner_instance: ACME, name: "Two" } });
  assert.equal(across.status, 200);
  assert.deepEqual(await grantsOfDoc(), [two]);
  // Older than the last move: refused; nobody, from a drive it is not in: not proven
  assert.equal((await gesture({ field: "move", as_of: t(2), owner_instance: INSTANCE("alice"), left: two })).status, 409);
  const unproven = await gesture({ field: "move", as_of: t(4), left: one, arrived: { source_id: `other-${run}`, owner_instance: ACME } });
  assert.deepEqual(unproven, { status: 403, body: { reason: "unproven" } });
  // S3: back to the Drive of the owner
  assert.equal((await gesture({ field: "move", as_of: t(5), owner_instance: INSTANCE("alice"), left: two })).status, 200);
  assert.deepEqual(await grantsOfDoc(), []);
});
