import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ADMIN, Browser, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

// alice and bob are people of acme (stack/lemonldap/render.py)
const ACME = "acme";
const ALICE = "alice@grist-drive.test";
const BOB = "bob@grist-drive.test";
const ERIN = "erin@grist-drive.test";
const run = Date.now().toString(36);
const SHARING = `drive-${run}`;
const at = (s: number) => new Date(Date.UTC(2026, 11, 24, 10, 0, s)).toISOString();
const alice = new Browser();
const bob = new Browser();
let events: Awaited<ReturnType<typeof listen>>;
let domain: string;
let workspaceId: number;

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const asGrist = { origin: GRIST, "x-requested-with": "XMLHttpRequest", "content-type": "application/json" };
const api = async (who: Browser, method: string, path: string, body?: unknown) => {
  const res = await who.request(`${GRIST}/o/${domain}${path}`, { method, headers: asGrist, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const drive = (sharingId: string, s: number, name = "Projet Alpha", owner = "alice") => admin("PUT", `/drives/${sharingId}/`, {
  instance: `https://${INSTANCE(owner)}/`, organization_id: ACME, owner_email: `${owner}@grist-drive.test`, name,
  root_id: `${sharingId}-root`, at: at(s),
});
const remove = (sharingId: string, s: number, permanent = false, owner = "alice", reason: string | null = "trashed") =>
  admin("POST", `/drives/${sharingId}/remove`, { instance: `https://${INSTANCE(owner)}/`, at: at(s), permanent, reason });
const rename = (sharingId: string, s: number, name: string) => admin("POST", `/drives/${sharingId}/rename`,
  { instance: `https://${INSTANCE("alice")}/`, name, at: at(s) });

before(async () => {
  events = await listen(`drives-${run}`);
  assert.ok([200, 201].includes((await admin("PUT", `/sites/${ACME}/`, { name: "Acme" })).status));
  await admin("POST", `/sites/${ACME}/members/`, { add: [ALICE, BOB], at: new Date().toISOString() });
  domain = (await admin("GET", `/sites/${ACME}/`)).body.domain;
  await alice.login(`${GRIST}/o/${domain}/`, "alice");
  await bob.login(`${GRIST}/o/${domain}/`, "bob");
});
after(() => events.close());

test("a shared drive gets a workspace in the site of its organization, which its writers edit and its readers view", async () => {
  const made = await drive(SHARING, 1);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  workspaceId = made.body.workspace_id;
  await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: SHARING, as_of: at(1),
    members: [{ email: ALICE }, { email: BOB, read_only: true }],
  });
  assert.equal((await api(alice, "GET", `/api/workspaces/${workspaceId}`)).body.access, "editors");
  assert.equal((await api(bob, "GET", `/api/workspaces/${workspaceId}`)).body.access, "viewers");
});

test("the same creation played again changes nothing, an older state does not rename it, a newer one does", async () => {
  assert.deepEqual((await drive(SHARING, 1)).body, { state: "live", workspace_id: workspaceId });
  await drive(SHARING, 0, "Old name");
  assert.equal((await api(alice, "GET", `/api/workspaces/${workspaceId}`)).body.name, "Projet Alpha");
  await drive(SHARING, 2, "Projet Beta");
  assert.equal((await api(alice, "GET", `/api/workspaces/${workspaceId}`)).body.name, "Projet Beta");
});

test("a document made in the workspace asks for its pointer at the root of the drive", async () => {
  const doc = await api(alice, "POST", `/api/workspaces/${workspaceId}/docs`, { name: "Budget" });
  assert.equal(doc.status, 200, JSON.stringify(doc.body));
  const created = (await events.events((e) => e.data?.id === doc.body)).find((e) => e.data?.id === doc.body);
  assert.equal(created?.data.placement?.dir_id, `${SHARING}-root`);
  assert.equal(created?.data.placement?.instance, INSTANCE("alice"));
  assert.ok(created?.data.placement?.proof);
});

test("only the instance that owns a drive changes it", async () => {
  assert.equal((await remove(SHARING, 3, true, "bob")).status, 409);
  assert.equal((await drive(SHARING, 3, "Projet Gamma", "bob")).status, 409);
  assert.equal((await admin("POST", `/drives/${SHARING}/remove`, { at: at(3) })).status, 400);
  assert.equal((await admin("GET", `/drives/${SHARING}/`)).body.state, "live");
  assert.equal((await api(alice, "GET", `/api/workspaces/${workspaceId}`)).body.name, "Projet Beta");
});

test("a removed drive puts its workspace in the trash, a late creation does not take it out, a destruction deletes it", async () => {
  assert.deepEqual((await remove(SHARING, 3)).body, { state: "removed" });
  const trashed = await api(alice, "GET", `/api/workspaces/${workspaceId}?showRemoved=1`);
  assert.ok(trashed.body?.removedAt, JSON.stringify(trashed.body));
  assert.equal((await drive(SHARING, 4)).body.state, "removed");
  assert.deepEqual((await remove(SHARING, 5, true)).body, { state: "destroyed" });
  assert.equal((await api(alice, "GET", `/api/workspaces/${workspaceId}?showRemoved=1`)).status, 404);
});

test("a drive whose removal comes before its creation never gets a workspace", async () => {
  const late = `late-${run}`;
  assert.deepEqual((await remove(late, 2)).body, { state: "removed" });
  assert.deepEqual((await drive(late, 1)).body, { state: "removed", workspace_id: null });
});

test("the root of a removed drive back from the trash takes its workspace back, until the drive is destroyed", async () => {
  const back = `back-${run}`;
  const restore = (s: number, owner = "alice") => admin("POST", `/drives/${back}/restore`,
    { instance: `https://${INSTANCE(owner)}/`, at: at(s) });
  const id = (await drive(back, 10)).body.workspace_id;
  await admin("PUT", "/grants/members/", { source_kind: "shared_drive", source_id: back, as_of: at(10), members: [{ email: ALICE }] });
  await remove(back, 11);
  assert.equal((await restore(12, "bob")).status, 409);
  assert.deepEqual(await restore(12), { status: 200, body: { state: "revoked" } });
  const ws = await api(alice, "GET", `/api/workspaces/${id}`);
  assert.equal(ws.status, 200, JSON.stringify(ws.body));
  assert.equal(ws.body.removedAt ?? null, null);
  // Played again, or older than a new removal: nothing
  assert.deepEqual(await restore(12), { status: 200, body: { state: "revoked" } });
  await remove(back, 14);
  assert.deepEqual(await restore(13), { status: 200, body: { state: "removed" } });
  await remove(back, 15, true);
  assert.deepEqual(await restore(16), { status: 409, body: { reason: "destroyed" } });
  assert.equal((await admin("POST", `/drives/never-${run}/restore`, { instance: `https://${INSTANCE("alice")}/`, at: at(1) })).status, 404);
});

test("a drive without organization gets its workspace in the personal site of its owner, shared with its members only", async () => {
  const solo = `solo-${run}`;
  const erin = new Browser();
  await erin.login(`${GRIST}/o/docs/`, "erin");
  const personal = (who: Browser, path: string) => who.request(`${GRIST}/o/docs${path}`, { headers: asGrist })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const made = await admin("PUT", `/drives/${solo}/`, {
    instance: `https://${INSTANCE("alice")}/`, owner_email: ALICE, name: "Voyage", root_id: `${solo}-root`, at: at(1),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.workspace_id;
  await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: solo, as_of: at(1),
    members: [{ email: ALICE }, { email: BOB }, { email: ERIN, read_only: true }],
  });
  const ws = await personal(alice, `/api/workspaces/${id}`);
  // In her personal site, which she owns
  assert.ok(ws.body.org.owner, JSON.stringify(ws.body));
  assert.equal(ws.body.access, "owners");
  assert.equal((await personal(bob, `/api/workspaces/${id}`)).body.access, "editors");
  assert.equal((await personal(erin, `/api/workspaces/${id}`)).body.access, "viewers");
  // The members find it among the workspaces of their own personal site, as shared with them
  const seen = (await personal(bob, "/api/orgs/current/workspaces")).body.map((w: any) => w.id);
  assert.ok(seen.includes(id), JSON.stringify(seen));
  // The rest of the personal site of alice stays hers
  const home = (await personal(alice, "/api/orgs/current/workspaces")).body.find((w: any) => w.name === "Home");
  const own = await alice.request(`${GRIST}/o/docs/api/workspaces/${home.id}/docs`,
    { method: "POST", headers: asGrist, body: JSON.stringify({ name: `Mine ${run}` }) }).then((r) => r.json());
  assert.ok([403, 404].includes((await personal(bob, `/api/docs/${own}`)).status));
  // A member who leaves the drive loses the workspace
  await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: solo, as_of: at(2), members: [{ email: ALICE }, { email: BOB }],
  });
  assert.ok([403, 404].includes((await personal(erin, `/api/workspaces/${id}`)).status));
});

test("a document created from a folder of a drive is made in its workspace, for a writer of the drive", async () => {
  const made = `made-${run}`;
  const id = (await drive(made, 1)).body.workspace_id;
  await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: made, as_of: at(1), members: [{ email: ALICE }, { email: BOB, read_only: true }],
  });
  const create = (who: Browser, body: Record<string, string>) => who.request(`${GRIST}/twake/api/documents`, {
    method: "POST", headers: asGrist, body: JSON.stringify({ instance: INSTANCE("alice"), ...body }),
  }).then((r) => r.json() as Promise<{ id: string, url: string }>);
  const workspaceOf = async (docId: string) => (await api(alice, "GET", `/api/docs/${docId}`)).body?.workspace?.id;
  // Drive names the drive of a subfolder; the root of the drive is enough on its own
  const fromSub = await create(alice, { dir_id: "some-subfolder", drive_id: made });
  assert.equal(await workspaceOf(fromSub.id), id);
  assert.ok(fromSub.url.includes(`/o/${domain}/`), fromSub.url);
  assert.equal(await workspaceOf((await create(alice, { dir_id: `${made}-root` })).id), id);
  // A reader may not add to the workspace: her document stays in her personal site
  const byBob = await create(bob, { dir_id: "some-subfolder", drive_id: made });
  const personal = await bob.request(`${GRIST}/o/docs/api/docs/${byBob.id}`, { headers: asGrist }).then((r) => r.json());
  assert.ok(personal.workspace?.org?.owner, JSON.stringify(personal));
});

test("a root shared again takes back the workspace of its earlier drive, out of the trash", async () => {
  const first = `first-${run}`;
  const second = `second-${run}`;
  const id = (await drive(first, 1)).body.workspace_id;
  await remove(first, 2);
  const again = await admin("PUT", `/drives/${second}/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, name: "Projet Alpha bis", root_id: `${first}-root`, at: at(3),
  });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.equal(again.body.workspace_id, id);
  await admin("PUT", "/grants/members/", { source_kind: "shared_drive", source_id: second, as_of: at(3), members: [{ email: BOB }] });
  const ws = await api(bob, "GET", `/api/workspaces/${id}`);
  assert.equal(ws.body.access, "editors", JSON.stringify(ws.body));
  assert.equal(ws.body.name, "Projet Alpha bis");
  assert.equal(ws.body.removedAt ?? null, null);
  // The old drive keeps a tombstone: its late destruction leaves the workspace alone
  assert.deepEqual((await admin("GET", `/drives/${first}/`)).body, { sharing_id: first, workspace_id: null, state: "removed" });
  await remove(first, 4, true);
  assert.equal((await api(bob, "GET", `/api/workspaces/${id}`)).status, 200);
});

test("a drive its owner stops sharing stays hers in the team site, and its members lose it", async () => {
  const kept = `kept-${run}`;
  const made = await admin("PUT", `/drives/${kept}/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, owner_email: ALICE, name: "Archives",
    root_id: `${kept}-root`, at: at(1),
  });
  const id = made.body.workspace_id;
  await admin("PUT", "/grants/members/", { source_kind: "shared_drive", source_id: kept, as_of: at(1), members: [{ email: BOB }] });
  assert.equal((await api(bob, "GET", `/api/workspaces/${id}`)).body.access, "editors");
  const byBob = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name: `By bob ${run}` })).body;
  assert.deepEqual((await remove(kept, 2, false, "alice", "revoked")).body, { state: "revoked" });
  const ws = await api(alice, "GET", `/api/workspaces/${id}`);
  assert.equal(ws.body.access, "owners", JSON.stringify(ws.body));
  assert.equal(ws.body.removedAt ?? null, null);
  assert.equal((await api(alice, "POST", `/api/workspaces/${id}/docs`, { name: `Notes ${run}` })).status, 200);
  assert.equal((await api(alice, "GET", `/api/docs/${byBob}`)).status, 200);
  // bob keeps only the document he made, which Grist gives its creator: he sees no other document of the workspace
  const bobWs = await api(bob, "GET", `/api/workspaces/${id}`);
  assert.deepEqual(bobWs.body.docs.map((d: { id: string }) => d.id), [byBob], JSON.stringify(bobWs.body));
  assert.equal((await api(bob, "GET", `/api/docs/${byBob}`)).body.access, "owners");
  // Played again, or a late creation: nothing; a rename no longer reaches it
  assert.deepEqual((await remove(kept, 2, false, "alice", "revoked")).body, { state: "revoked" });
  assert.equal((await drive(kept, 3)).body.state, "revoked");
  assert.deepEqual((await rename(kept, 3, "Renamed")).body, { state: "revoked" });
  // Its folder goes to the trash, then comes back: the workspace follows, still hers
  assert.deepEqual((await remove(kept, 4)).body, { state: "removed" });
  assert.ok((await api(alice, "GET", `/api/workspaces/${id}?showRemoved=1`)).body?.removedAt);
  const back = await admin("POST", `/drives/${kept}/restore`, { instance: `https://${INSTANCE("alice")}/`, at: at(5) });
  assert.deepEqual(back.body, { state: "revoked" });
  assert.equal((await api(alice, "GET", `/api/workspaces/${id}`)).body.access, "owners");
  assert.deepEqual((await remove(kept, 6, true)).body, { state: "destroyed" });
  assert.equal((await api(alice, "GET", `/api/workspaces/${id}?showRemoved=1`)).status, 404);
});

test("a removal without reason, from an older stack, keeps the workspace", async () => {
  const old = `old-${run}`;
  const id = (await drive(old, 1)).body.workspace_id;
  assert.deepEqual((await remove(old, 2, false, "alice", null)).body, { state: "revoked" });
  assert.equal((await api(alice, "GET", `/api/workspaces/${id}?showRemoved=1`)).body.removedAt ?? null, null);
});

test("a root shared again takes back the workspace its owner kept", async () => {
  const first = `kept1-${run}`;
  const id = (await drive(first, 1)).body.workspace_id;
  await remove(first, 2, false, "alice", "revoked");
  const again = await admin("PUT", `/drives/kept2-${run}/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, name: "Again", root_id: `${first}-root`, at: at(3),
  });
  assert.equal(again.body.workspace_id, id, JSON.stringify(again.body));
});

test("renaming a drive renames its workspace, unless a newer name is known", async () => {
  const named = `named-${run}`;
  const id = (await drive(named, 1)).body.workspace_id;
  await admin("PUT", "/grants/members/", { source_kind: "shared_drive", source_id: named, as_of: at(1), members: [{ email: ALICE }] });
  assert.deepEqual((await rename(named, 2, "Projet Delta")).body, { state: "live" });
  assert.equal((await api(alice, "GET", `/api/workspaces/${id}`)).body.name, "Projet Delta");
  await rename(named, 1, "Too late");
  await drive(named, 2, "Same date");
  assert.equal((await api(alice, "GET", `/api/workspaces/${id}`)).body.name, "Projet Delta");
  assert.deepEqual((await rename(`unknown-${run}`, 2, "Nobody")).body, { reason: "no_drive" });
  assert.equal((await rename(named, 3, "")).status, 400);
});

test("a removal from another instance does not stop the drive of its owner", async () => {
  const other = `other-${run}`;
  assert.deepEqual((await remove(other, 2, true, "bob")).body, { state: "destroyed" });
  const made = await drive(other, 1);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.state, "live");
});
