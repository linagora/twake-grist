import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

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

/** A document of alice, cut from the workspace and shared with bob by e-mail */
const cutAndShared = async (id: number) => {
  const doc = (await api(alice, "POST", `/api/workspaces/${id}/docs`, { name: `Hers ${run}` })).body;
  const delta = { maxInheritedRole: null, users: { [BOB]: "viewers" } };
  assert.equal((await api(alice, "PATCH", `/api/docs/${doc}/access`, { delta })).status, 200);
  return doc;
};

/** "Create > Grist" from a folder of a drive of alice, with the creation proof its event carries */
const fromDrive = async (who: Browser, dirId: string, driveId: string, uid = "alice") => {
  const { id } = await who.request(`${GRIST}/twake/api/documents`, {
    method: "POST", headers: asGrist, body: JSON.stringify({ instance: INSTANCE(uid), dir_id: dirId, drive_id: driveId }),
  }).then((r) => r.json() as Promise<{ id: string }>);
  const created = (await events.events((e) => e.data?.id === id)).find((e) => e.data?.id === id);
  return { id, proof: created!.data.placement.proof as string };
};
/** The pointer of a creation landed: in the drive `sharingId`, or outside any drive */
const landed = (doc: { id: string, proof: string }, sharingId?: string) =>
  admin("POST", `/documents/${doc.id}/grants/`, {
    creation_proof: doc.proof, as_of: at(2),
    ...(sharingId && { source_kind: "shared_drive", source_id: sharingId, name: "Drive", owner_instance: INSTANCE("alice") }),
  });
/** A document as a person finds it, in the team site or the merged one; null when she does not reach it */
const docOf = async (who: Browser, id: string) => {
  for (const org of [domain, "docs"]) {
    const res = await who.request(`${GRIST}/o/${org}/api/docs/${id}`, { headers: asGrist });
    if (res.status === 200) { return res.json() as Promise<any>; }
  }
  return null;
};
const membersOfDrive = (sharingId: string, s: number, list: string[]) => admin("PUT", "/grants/members/",
  { source_kind: "shared_drive", source_id: sharingId, as_of: at(s), members: list.map((email) => ({ email })) });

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

test("the members of a drive without organization find its workspace among those of their own site", async () => {
  // An owner new at each run: nothing but the drive ever linked her personal site to bob
  const owner = `owner-${run}@grist-drive.test`;
  const listed = `listed-${run}`;
  const made = await admin("PUT", `/drives/${listed}/`, {
    instance: `https://${INSTANCE(`owner-${run}`)}/`, owner_email: owner, name: "Listed", root_id: `${listed}-root`, at: at(1),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await membersOfDrive(listed, 1, [owner, BOB]);
  const seen = await bob.request(`${GRIST}/o/docs/api/orgs/current/workspaces`, { headers: asGrist })
    .then(async (r) => (await r.json() as any[]).map((w) => w.id));
  assert.ok(seen.includes(made.body.workspace_id), JSON.stringify(seen));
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
  await admin("PUT", "/grants/members/", { source_kind: "shared_drive", source_id: kept, as_of: at(1),
    members: [{ email: ALICE }, { email: BOB }] });
  assert.equal((await api(bob, "GET", `/api/workspaces/${id}`)).body.access, "editors");
  const byBob = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name: `By bob ${run}` })).body;
  // Out of reach of the workspace, and in the trash: bob loses those too
  const cut = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name: `Cut ${run}` })).body;
  assert.equal((await api(bob, "PATCH", `/api/docs/${cut}/access`, { delta: { maxInheritedRole: null } })).status, 200);
  assert.ok([403, 404].includes((await api(alice, "GET", `/api/docs/${cut}`)).status));
  const hers = await cutAndShared(id);
  const binned = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name: `Binned ${run}` })).body;
  assert.equal((await api(bob, "POST", `/api/docs/${binned}/remove`)).status, 200);
  assert.deepEqual((await remove(kept, 2, false, "alice", "revoked")).body, { state: "revoked" });
  const ws = await api(alice, "GET", `/api/workspaces/${id}`);
  assert.equal(ws.body.access, "owners", JSON.stringify(ws.body));
  assert.equal(ws.body.removedAt ?? null, null);
  assert.equal((await api(alice, "POST", `/api/workspaces/${id}/docs`, { name: `Notes ${run}` })).status, 200);
  assert.equal((await api(alice, "POST", `/api/docs/${binned}/unremove`)).status, 200);
  for (const doc of [byBob, cut, binned, hers]) {
    assert.equal((await api(alice, "GET", `/api/docs/${doc}`)).status, 200);
    assert.ok([403, 404].includes((await api(bob, "GET", `/api/docs/${doc}`)).status));
  }
  assert.ok([403, 404].includes((await api(bob, "GET", `/api/workspaces/${id}`)).status));
  // What alice shares afterwards is taken back with the restoration of the folder
  assert.equal((await api(alice, "PATCH", `/api/docs/${byBob}/access`, { delta: { users: { [BOB]: "viewers" } } })).status, 200);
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
  assert.ok([403, 404].includes((await api(bob, "GET", `/api/docs/${byBob}`)).status));
  assert.deepEqual((await remove(kept, 6, true)).body, { state: "destroyed" });
  assert.equal((await api(alice, "GET", `/api/workspaces/${id}?showRemoved=1`)).status, 404);
});

test("a member who leaves a drive still shared loses the documents he made in its workspace", async () => {
  const left = `left-${run}`;
  const id = (await drive(left, 1)).body.workspace_id;
  const members = (s: number, list: string[]) => admin("PUT", "/grants/members/",
    { source_kind: "shared_drive", source_id: left, as_of: at(s), members: list.map((email) => ({ email })) });
  const change = (s: number, body: { add?: string[], remove?: string[] }) => admin("POST", "/grants/members/", {
    source_kind: "shared_drive", source_id: left, at: at(s),
    add: body.add?.map((email) => ({ email })), remove: body.remove?.map((email) => ({ email })),
  });
  await members(1, [ALICE, BOB]);
  const make = async () => (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name: `Leaving ${run}` })).body;
  const first = await make();
  const hers = await cutAndShared(id);
  assert.equal((await members(2, [ALICE])).status, 200);
  for (const doc of [first, hers]) {
    assert.ok([403, 404].includes((await api(bob, "GET", `/api/docs/${doc}`)).status));
    assert.equal((await api(alice, "GET", `/api/docs/${doc}`)).status, 200);
  }
  // The document cut from the workspace is hers
  assert.equal((await api(alice, "GET", `/api/docs/${hers}/access`)).body.maxInheritedRole, null);
  // Back in the drive, what he makes stays in its workspace when an older removal arrives late
  await change(4, { add: [BOB] });
  const second = await make();
  await change(3, { remove: [BOB] });
  assert.equal((await api(bob, "GET", `/api/docs/${second}`)).body.access, "owners");
  assert.equal((await change(5, { remove: [BOB] })).status, 200);
  assert.ok([403, 404].includes((await api(bob, "GET", `/api/docs/${second}`)).status));
  assert.equal((await api(alice, "GET", `/api/docs/${second}`)).status, 200);
});

/** A drive in the site of acme, recorded without owner_email on the instance of `owner`, with a document of each member */
const unnamedDrive = async (name: string, owner = "alice") => {
  const made = await admin("PUT", `/drives/${name}/`, {
    instance: `https://${INSTANCE(owner)}/`, organization_id: ACME, name, root_id: `${name}-root`, at: at(1),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const make = async (who: Browser) =>
    (await api(who, "POST", `/api/workspaces/${made.body.workspace_id}/docs`, { name })).body as string;
  return { alices: await make(alice), bobs: await make(bob) };
};
const assertOwnedByAlice = async (docs: { alices: string, bobs: string }) => {
  assert.equal((await docOf(alice, docs.alices))?.access, "owners");
  assert.equal(await docOf(bob, docs.bobs), null);
};
const restore = (name: string, s: number) => admin("POST", `/drives/${name}/restore`,
  { instance: `https://${INSTANCE("alice")}/`, at: at(s) });

test("a drive recorded without owner_email finds its owner by her instance when it is revoked", async () => {
  const name = `unnamed-${run}`;
  const docs = await unnamedDrive(name);
  assert.equal((await remove(name, 2, false, "alice", "revoked")).status, 200);
  await assertOwnedByAlice(docs);
});

test("a drive recorded without owner_email finds its owner by her instance when it comes back from the trash", async () => {
  const name = `unnamed-back-${run}`;
  const docs = await unnamedDrive(name);
  assert.equal((await remove(name, 2)).status, 200);
  assert.equal((await restore(name, 3)).status, 200);
  await assertOwnedByAlice(docs);
});

test("an emptied drive recorded without owner_email finds its owner by her instance", async () => {
  const name = `unnamed-emptied-${run}`;
  const docs = await unnamedDrive(name);
  assert.equal((await membersOfDrive(name, 2, [])).status, 200);
  await assertOwnedByAlice(docs);
  assert.equal((await remove(name, 3, false, "alice", "revoked")).status, 200);
  await assertOwnedByAlice(docs);
});

test("an emptied drive without a known owner is revoked and its teams leave the workspace", async () => {
  const name = `ownerless-${run}`;
  await unnamedDrive(name, "nobody");
  const db = database();
  const teams = () => db.run(`SELECT count(*) FROM twake_drives d JOIN acl_rules a ON a.workspace_id = d.workspace_id
    JOIN group_groups gg ON gg.group_id = a.group_id JOIN groups g ON g.id = gg.subgroup_id
    WHERE d.sharing_id = '${name}' AND g.type = 'team'`);
  try {
    assert.deepEqual(await teams(), ["2"]);
    assert.equal((await membersOfDrive(name, 2, [])).status, 200);
    assert.deepEqual((await remove(name, 3, false, "nobody", "revoked")).body, { state: "revoked" });
    assert.deepEqual(await teams(), ["0"]);
  } finally {
    db.close();
  }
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

test("a document already in the workspace of its drive is not taken back there once moved in Grist", async () => {
  const there = `there-${run}`;
  const id = (await drive(there, 1)).body.workspace_id;
  await membersOfDrive(there, 1, [ALICE]);
  const doc = await fromDrive(alice, `${there}-root`, there);
  assert.equal((await landed(doc, there)).status, 201);
  const home = await alice.request(`${GRIST}/o/docs/api/orgs/current/workspaces`, { headers: asGrist })
    .then(async (r) => (await r.json() as any[]).find((w) => w.name === "Home").id);
  assert.equal((await api(alice, "PATCH", `/api/docs/${doc.id}/move`, { workspace: home })).status, 200);
  await drive(there, 2);
  assert.equal((await docOf(alice, doc.id))?.workspace.id, home);
});

test("documents created from a drive before it has its workspace enter it when it is born, their address kept", async () => {
  const early = `early-${run}`;
  await membersOfDrive(early, 1, [ALICE, BOB]);
  const doc = await fromDrive(alice, `${early}-root`, early);
  assert.equal((await landed(doc, early)).status, 201);
  const id = (await drive(early, 1)).body.workspace_id;
  for (const who of [alice, bob]) { assert.equal((await docOf(who, doc.id))?.workspace.id, id); }
  const opened = await alice.go(`${GRIST}/twake/open/${doc.id}`);
  assert.equal(opened.res.status, 200);
  assert.ok(opened.url.pathname.startsWith(`/o/${domain}/`), opened.url.href);
  // Played again: it stays
  assert.equal((await drive(early, 1)).status, 200);
  assert.equal((await docOf(alice, doc.id))?.workspace.id, id);
});

const PSQL = (process.env.GRIST_PSQL ??
  "docker compose -f stack/compose.yml exec -T grist-postgres psql -U grist -d grist").split(" ");

/** A session on the database of Grist, to hold a lock where a test needs the extension to wait */
const database = () => {
  const child = spawn(PSQL[0], [...PSQL.slice(1), "-qAt", "-v", "ON_ERROR_STOP=1"], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const run = async (query: string) => {
    child.stdin.write(`${query};\n\\echo done\n`);
    const rows: string[] = [];
    for (;;) {
      const { value, done } = await lines.next();
      assert.ok(!done, `psql stopped on: ${query}`);
      if (value === "done") { return rows; }
      rows.push(value);
    }
  };
  return { run, close: () => child.stdin.end() };
};

/** Runs `meanwhile` while what writes the row of a document waits for it */
const holdingDocument = async (docId: string, blocked: () => Promise<unknown>,
                               meanwhile: (run: (query: string) => Promise<string[]>) => Promise<unknown>) => {
  const holder = database();
  const watcher = database();
  try {
    await holder.run(`BEGIN; SELECT 1 FROM docs WHERE id = '${docId}' FOR UPDATE`);
    const pending = blocked();
    const waiting = "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'";
    for (let i = 0; i < 100 && (await watcher.run(waiting))[0] === "0"; i++) { await sleep(100); }
    assert.notEqual((await watcher.run(waiting))[0], "0", "nothing waited for the document");
    await meanwhile(watcher.run);
    await holder.run("COMMIT");
    return await pending;
  } finally {
    holder.close();
    watcher.close();
  }
};

/** Two documents created from a drive that has no workspace yet, waiting to enter it */
const pendingDocs = async (name: string, who = alice, uid = "alice") => {
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const docs = [];
  for (let i = 0; i < 2; i++) {
    const doc = await fromDrive(who, `${name}-root`, name, uid);
    assert.equal((await landed(doc, name)).status, 201);
    docs.push(doc.id);
  }
  return docs;
};

test("a revocation waits for the document entering the workspace, and takes it from its members", async () => {
  const revoked = `revoked-${run}`;
  const [first] = await pendingDocs(revoked, bob, "bob");
  let removal: ReturnType<typeof remove> | undefined;
  await holdingDocument(first, () => drive(revoked, 1), async () => {
    removal = remove(revoked, 3, false, "alice", "revoked");
    await Promise.race([removal, sleep(2000)]);
  });
  assert.equal((await removal!).status, 200);
  // The teams of the drive go with the member events: what the sweep takes is the access of his own
  const { owners } = (await admin("GET", `/documents/${first}/`)).body;
  assert.ok(!owners.some((o: any) => o.email === BOB), JSON.stringify(owners));
});

test("a document enters the workspace by its creator, though another owner of it does not write to the drive", async () => {
  const owned = `owned-${run}`;
  const [first] = await pendingDocs(owned, bob, "bob");
  const delta = { users: { [ALICE]: "owners" } };
  assert.equal((await bob.request(`${GRIST}/o/docs/api/docs/${first}/access`,
    { method: "PATCH", headers: asGrist, body: JSON.stringify({ delta }) })).status, 200);
  await membersOfDrive(owned, 2, [BOB]);
  const id = (await drive(owned, 1)).body.workspace_id;
  assert.equal((await docOf(bob, first))?.workspace.id, id);
});

test("a creation whose pointer lands outside the drive it was asked from does not stay in its workspace", async () => {
  const forged = `forged-${run}`;
  const id = (await drive(forged, 1)).body.workspace_id;
  await membersOfDrive(forged, 1, [ALICE, BOB]);
  const doc = await fromDrive(alice, "a-folder-outside-the-drive", forged);
  assert.equal((await docOf(alice, doc.id))?.workspace.id, id);
  assert.equal((await landed(doc)).status, 200);
  assert.notEqual((await docOf(alice, doc.id))?.workspace.id, id);
  assert.equal(await docOf(bob, doc.id), null);
  // Where it was asked from, it stays
  const real = await fromDrive(alice, "a-subfolder", forged);
  assert.equal((await landed(real, forged)).status, 201);
  assert.equal((await docOf(bob, real.id))?.workspace.id, id);
});

const moveOut = (docId: string, left: string, author?: string) => admin("POST", `/documents/${docId}/gestures/apply/`, {
  field: "move", as_of: at(20), left, ...(author && { author_instance: INSTANCE(author) }),
});

test("a document moved out of its drive leaves the workspace for the personal site of its creator", async () => {
  const out = `out-${run}`;
  const id = (await drive(out, 1)).body.workspace_id;
  await membersOfDrive(out, 1, [ALICE, BOB]);
  const doc = await fromDrive(alice, `${out}-root`, out);
  assert.equal((await landed(doc, out)).status, 201);
  assert.equal((await docOf(bob, doc.id))?.workspace.id, id);
  assert.equal((await moveOut(doc.id, out, "alice")).status, 200);
  const hers = await docOf(alice, doc.id);
  assert.notEqual(hers?.workspace.id, id);
  assert.ok(hers.workspace.org.owner, JSON.stringify(hers));
  assert.equal(await docOf(bob, doc.id), null);
  const opened = await alice.go(`${GRIST}/twake/open/${doc.id}`);
  assert.equal(opened.res.status, 200);
});

test("a document whose creator lost it leaves the drive cut from the workspace, and is not lost", async () => {
  const gone = `gone-${run}`;
  const id = (await drive(gone, 1)).body.workspace_id;
  await membersOfDrive(gone, 1, [ALICE, BOB]);
  const doc = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name: `His ${run}` })).body;
  const pointer = (await events.events((e) => e.data?.id === doc)).find((e) => e.data?.id === doc)!.data.placement;
  assert.equal((await landed({ id: doc, proof: pointer.proof }, gone)).status, 201);
  // bob leaves the drive: his own access to the document goes
  await membersOfDrive(gone, 2, [ALICE]);
  assert.equal((await moveOut(doc, gone)).status, 200);
  for (const who of [alice, bob]) { assert.equal(await docOf(who, doc), null); }
  // The account of the installation, which owns the site, now owns it
  assert.equal((await admin("GET", `/documents/${doc}/`)).body.owners.length, 1);
});

test("a document taken out of a drive while the drive takes its documents in does not enter its workspace", async () => {
  const racing = `racing-${run}`;
  const [first, second] = await pendingDocs(racing);
  const made = await holdingDocument(first, () => drive(racing, 1), async () => {
    assert.equal((await moveOut(second, racing, "alice")).status, 200);
  }) as Awaited<ReturnType<typeof drive>>;
  assert.equal(made.status, 201);
  assert.equal((await docOf(alice, first))?.workspace.id, made.body.workspace_id);
  assert.notEqual((await docOf(alice, second))?.workspace.id, made.body.workspace_id);
  assert.equal(await docOf(bob, second), null);
});

test("a move out keeps its grant until the document is out of the workspace, to be tried again after a failure", async () => {
  const atomic = `atomic-${run}`;
  await drive(atomic, 1);
  await membersOfDrive(atomic, 1, [ALICE, BOB]);
  const doc = await fromDrive(alice, `${atomic}-root`, atomic);
  assert.equal((await landed(doc, atomic)).status, 201);
  const moved = await holdingDocument(doc.id, () => moveOut(doc.id, atomic, "alice"), async (query) => {
    assert.deepEqual(await query(`SELECT count(*) FROM twake_grants WHERE doc_id = '${doc.id}'`), ["1"]);
  }) as Awaited<ReturnType<typeof moveOut>>;
  assert.equal(moved.status, 200);
  assert.equal(await docOf(bob, doc.id), null);
});

test("a copy made in a shared drive is born in its workspace, a copy made elsewhere in the personal site", async () => {
  const copies = `copies-${run}`;
  const id = (await drive(copies, 1)).body.workspace_id;
  await membersOfDrive(copies, 1, [ALICE, BOB]);
  const source = await fromDrive(alice, `${copies}-root`, copies);
  assert.equal((await landed(source, copies)).status, 201);
  const copy = async (key: string) => (await admin("POST", `/documents/${source.id}/copies/`,
    { key, owner_instance: INSTANCE("alice") })).body.id as string;
  const inside = await copy(`${INSTANCE("alice")}:in-${run}`);
  assert.equal((await admin("POST", `/documents/${inside}/grants/`, {
    copy_key: `${INSTANCE("alice")}:in-${run}`, as_of: at(2), source_kind: "shared_drive", source_id: copies,
    name: "Drive", owner_instance: INSTANCE("alice"),
  })).status, 201);
  assert.equal((await docOf(bob, inside))?.workspace.id, id);
  const elsewhere = await copy(`${INSTANCE("alice")}:out-${run}`);
  assert.ok((await docOf(alice, elsewhere)).workspace.org.owner);
  assert.equal(await docOf(bob, elsewhere), null);
});

test("an editor who did not create a document does not take it out of its drive", async () => {
  const edited = `edited-${run}`;
  const id = (await drive(edited, 1)).body.workspace_id;
  await membersOfDrive(edited, 1, [ALICE, BOB]);
  const doc = await fromDrive(alice, `${edited}-root`, edited);
  assert.equal((await landed(doc, edited)).status, 201);
  assert.equal((await moveOut(doc.id, edited, "bob")).status, 403);
  assert.equal((await docOf(bob, doc.id))?.workspace.id, id);
});

test("the owner of a drive takes out a document she did not create no more than in Docs, its creator does", async () => {
  const solo = `solo-${run}`;
  // Without organization: alice owns the drive, so the documents of its workspace
  const made = await admin("PUT", `/drives/${solo}/`, {
    instance: `https://${INSTANCE("alice")}/`, owner_email: ALICE, name: "Solo", root_id: `${solo}-root`, at: at(1),
  });
  const id = made.body.workspace_id;
  await membersOfDrive(solo, 1, [ALICE, BOB]);
  const doc = (await bob.request(`${GRIST}/o/docs/api/workspaces/${id}/docs`,
    { method: "POST", headers: asGrist, body: JSON.stringify({ name: `His ${run}` }) }).then((r) => r.json())) as string;
  const pointer = (await events.events((e) => e.data?.id === doc)).find((e) => e.data?.id === doc)!.data.placement;
  assert.equal((await landed({ id: doc, proof: pointer.proof }, solo)).status, 201);
  assert.equal((await moveOut(doc, solo, "alice")).status, 403);
  assert.equal((await docOf(bob, doc))?.workspace.id, id);
  assert.equal((await moveOut(doc, solo, "bob")).status, 200);
  assert.notEqual((await docOf(bob, doc))?.workspace.id, id);
  assert.equal(await docOf(alice, doc), null);
});

/** A copy of a document of the drive of `name`, and its grant, which the side service may deliver again */
const copyOfDriveDocument = async (name: string) => {
  const source = await fromDrive(alice, `${name}-root`, name);
  assert.equal((await landed(source, name)).status, 201);
  const key = `${INSTANCE("alice")}:${name}`;
  const copy = (await admin("POST", `/documents/${source.id}/copies/`, { key, owner_instance: INSTANCE("alice") }))
    .body.id as string;
  const pose = () => admin("POST", `/documents/${copy}/grants/`, {
    copy_key: key, as_of: at(2), source_kind: "shared_drive", source_id: name, name: "Drive",
    owner_instance: INSTANCE("alice"),
  });
  return { copy, pose };
};
const homeOfAlice = () => alice.request(`${GRIST}/o/docs/api/orgs/current/workspaces`, { headers: asGrist })
  .then(async (r) => (await r.json() as any[]).find((w) => w.name === "Home").id as number);

test("a grant replayed does not bring back a document moved in Grist, a grant given again does", async () => {
  const replayed = `replayed-${run}`;
  const id = (await drive(replayed, 1)).body.workspace_id;
  await membersOfDrive(replayed, 1, [ALICE, BOB]);
  const { copy, pose } = await copyOfDriveDocument(replayed);
  const first = await pose();
  assert.equal(first.status, 201);
  const home = await homeOfAlice();
  assert.equal((await api(alice, "PATCH", `/api/docs/${copy}/move`, { workspace: home })).status, 200);
  assert.equal((await pose()).status, 200);
  // Nor does a later state of the drive, which takes in the moves still due
  await drive(replayed, 2);
  assert.equal((await docOf(alice, copy))?.workspace.id, home);
  assert.equal((await admin("DELETE", `/documents/${copy}/grants/${first.body.id}/`)).status, 204);
  assert.equal((await pose()).status, 201);
  assert.equal((await docOf(alice, copy))?.workspace.id, id);
});

test("a grant replayed finishes the move its first delivery could not make", async () => {
  const unfinished = `unfinished-${run}`;
  const id = (await drive(unfinished, 1)).body.workspace_id;
  await membersOfDrive(unfinished, 1, [ALICE, BOB]);
  const { copy, pose } = await copyOfDriveDocument(unfinished);
  // Grist refuses the move to whom does not write to the workspace
  await membersOfDrive(unfinished, 2, [BOB]);
  assert.equal((await pose()).status, 201);
  assert.notEqual((await docOf(alice, copy))?.workspace.id, id);
  await membersOfDrive(unfinished, 3, [ALICE, BOB]);
  assert.equal((await pose()).status, 200);
  assert.equal((await docOf(alice, copy))?.workspace.id, id);
  // Finished, the move is not due any more
  const home = await homeOfAlice();
  assert.equal((await api(alice, "PATCH", `/api/docs/${copy}/move`, { workspace: home })).status, 200);
  assert.equal((await pose()).status, 200);
  await drive(unfinished, 4);
  assert.equal((await docOf(alice, copy))?.workspace.id, home);
});

test("a grant tried again after it failed gives back the teams of the other grants of the document", async () => {
  const other = `second-${run}`;
  const failed = `failed-${run}`;
  await drive(failed, 1);
  await membersOfDrive(failed, 1, [ALICE]);
  await drive(`source-${run}`, 1);
  await membersOfDrive(`source-${run}`, 1, [ALICE]);
  const { copy } = await copyOfDriveDocument(`source-${run}`);
  await membersOfDrive(other, 1, [BOB]);
  assert.equal((await admin("POST", `/documents/${copy}/gestures/apply/`, {
    field: "move", as_of: at(1), arrived: { source_id: other }, author_instance: INSTANCE("alice"),
  })).status, 200);
  assert.ok(await docOf(bob, copy));
  const give = () => admin("POST", `/documents/${copy}/grants/`, {
    copy_key: `${INSTANCE("alice")}:source-${run}`, as_of: at(2), source_kind: "shared_drive", source_id: failed,
    name: "Drive", owner_instance: INSTANCE("alice"),
  });
  const db = database();
  try {
    await db.run(`CREATE FUNCTION twake_test_refuse() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$`);
    await db.run(`CREATE TRIGGER twake_test_refuse BEFORE INSERT ON twake_grants FOR EACH ROW
      WHEN (NEW.source_id = '${failed}') EXECUTE FUNCTION twake_test_refuse()`);
    assert.notEqual((await give()).status, 201);
  } finally {
    await db.run("DROP TRIGGER IF EXISTS twake_test_refuse ON twake_grants; DROP FUNCTION IF EXISTS twake_test_refuse()");
    db.close();
  }
  assert.equal((await give()).status, 201);
  assert.ok(await docOf(bob, copy));
});

test("a grant replayed does not take a document out of the workspace of another drive", async () => {
  const from = `from-${run}`;
  await drive(from, 1);
  const to = (await drive(`to-${run}`, 1)).body.workspace_id;
  for (const name of [from, `to-${run}`]) { await membersOfDrive(name, 1, [ALICE, BOB]); }
  const { copy, pose } = await copyOfDriveDocument(from);
  assert.equal((await pose()).status, 201);
  assert.equal((await api(alice, "PATCH", `/api/docs/${copy}/move`, { workspace: to })).status, 200);
  assert.equal((await pose()).status, 200);
  assert.equal((await docOf(alice, copy))?.workspace.id, to);
});

test("a grant refused for its role moves nothing", async () => {
  const role = `role-${run}`;
  const id = (await drive(role, 1)).body.workspace_id;
  await membersOfDrive(role, 1, [ALICE, BOB]);
  const { copy, pose } = await copyOfDriveDocument(role);
  assert.equal((await pose()).status, 201);
  assert.equal((await admin("POST", `/documents/${copy}/grants/`, {
    copy_key: `${INSTANCE("alice")}:${role}`, as_of: at(2), source_kind: "shared_drive", source_id: `elsewhere-${run}`,
    role: "owner", owner_instance: INSTANCE("alice"),
  })).status, 400);
  assert.equal((await docOf(alice, copy))?.workspace.id, id);
});

test("a request does not wait for ever for the document another one holds", async () => {
  const doc = (await alice.request(`${GRIST}/o/docs/api/workspaces/${await homeOfAlice()}/docs`,
    { method: "POST", headers: asGrist, body: JSON.stringify({ name: `Held ${run}` }) }).then((r) => r.json())) as string;
  const holder = database();
  try {
    await holder.run(`INSERT INTO twake_gestures (doc_id) VALUES ('${doc}') ON CONFLICT DO NOTHING`);
    await holder.run(`BEGIN; SELECT 1 FROM twake_gestures WHERE doc_id = '${doc}' FOR UPDATE`);
    const res = await fetch(`${GRIST}/twake-service/documents/${doc}/gestures/apply/`, {
      method: "POST", headers: { ...ADMIN, "content-type": "application/json" }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ field: "title", title: "Held", as_of: at(30), author_instance: INSTANCE("alice") }),
    });
    assert.ok(res.status >= 400, `${res.status}`);
  } finally {
    await holder.run("ROLLBACK");
    holder.close();
  }
});

/** A drive of alice in the site of acme, where bob made a document that erin, outside the drive, reads */
const sharedByBob = async (name: string) => {
  const made = await admin("PUT", `/drives/${name}/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, owner_email: ALICE, name, root_id: `${name}-root`,
    at: at(1),
  });
  const id = made.body.workspace_id as number;
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const doc = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name })).body as string;
  const delta = { users: { [ERIN]: "viewers" } };
  assert.equal((await api(bob, "PATCH", `/api/docs/${doc}/access`, { delta })).status, 200);
  const erin = new Browser();
  await erin.login(`${GRIST}/o/docs/`, "erin");
  assert.equal((await docOf(erin, doc))?.access, "viewers");
  return { id, doc, erin };
};
/** The workspace and the document stay with the owner of the drive, out of the trash */
const assertKeptByAlice = async ({ id, doc, erin }: Awaited<ReturnType<typeof sharedByBob>>) => {
  const ws = (await api(alice, "GET", `/api/workspaces/${id}`)).body;
  assert.equal(ws.access, "owners", JSON.stringify(ws));
  assert.equal(ws.removedAt ?? null, null);
  assert.equal((await docOf(alice, doc))?.access, "owners");
  for (const who of [bob, erin]) { assert.equal(await docOf(who, doc), null); }
};

test("a root back from the trash before its removal comes leaves the workspace to the owner alone", async () => {
  const name = `crossed-${run}`;
  const shared = await sharedByBob(name);
  assert.deepEqual((await restore(name, 3)).body, { state: "revoked" });
  assert.deepEqual((await remove(name, 2)).body, { state: "revoked" });
  await assertKeptByAlice(shared);
});

/** A new drive on the root of `name`, which bob is not a member of */
const sharedAgain = async (name: string, s: number) => {
  const made = await admin("PUT", `/drives/${name}-again/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, owner_email: ALICE, name, root_id: `${name}-root`,
    at: at(s),
  });
  await membersOfDrive(`${name}-again`, s, [ALICE]);
  return made.body.workspace_id as number;
};

test("a root shared again before the removal of its old drive comes leaves the old accesses behind", async () => {
  const name = `recreated-${run}`;
  const shared = await sharedByBob(name);
  assert.equal(await sharedAgain(name, 3), shared.id);
  await remove(name, 2, false, "alice", "revoked");
  await assertKeptByAlice(shared);
});

test("a root trashed, restored and shared again before the restoration comes leaves the old accesses behind", async () => {
  const name = `replanted-${run}`;
  const shared = await sharedByBob(name);
  await remove(name, 2);
  assert.equal(await sharedAgain(name, 4), shared.id);
  await restore(name, 3);
  await assertKeptByAlice(shared);
});

test("a document its creator cannot have back enters the drive it moved to, and outlives the drive it left", async () => {
  const from = `left-behind-${run}`;
  const to = `${from}-to`;
  const fromId = (await drive(from, 1)).body.workspace_id;
  await membersOfDrive(from, 1, [ALICE, BOB]);
  const toId = (await drive(to, 1)).body.workspace_id;
  await membersOfDrive(to, 1, [ALICE, ERIN]);
  const doc = (await api(bob, "POST", `/api/workspaces/${fromId}/docs`, { name: from })).body;
  const pointer = (await events.events((e) => e.data?.id === doc)).find((e) => e.data?.id === doc)!.data.placement;
  assert.equal((await landed({ id: doc, proof: pointer.proof }, from)).status, 201);
  await membersOfDrive(from, 2, [ALICE]);
  assert.equal((await admin("POST", `/documents/${doc}/gestures/apply/`, {
    field: "move", as_of: at(20), left: from, arrived: { source_id: to, owner_instance: INSTANCE("alice") },
  })).status, 200);
  assert.deepEqual((await remove(from, 21, true)).body, { state: "destroyed" });
  const erin = new Browser();
  await erin.login(`${GRIST}/o/docs/`, "erin");
  assert.equal((await docOf(erin, doc))?.workspace.id, toId);
  assert.equal((await docOf(alice, doc))?.workspace.id, toId);
  assert.equal(await docOf(bob, doc), null);
});

/** A drive without organization, in the personal site of erin */
const solo = (name: string, s: number, root = `${name}-root`) => admin("PUT", `/drives/${name}/`, {
  instance: `https://${INSTANCE("erin")}/`, owner_email: ERIN, name, root_id: root, at: at(s),
});
const erinsSite = async () => {
  const erin = new Browser();
  await erin.login(`${GRIST}/o/docs/`, "erin");
  const request = (path: string, body?: unknown, method = body ? "POST" : "GET") => erin.request(
    `${GRIST}/o/docs/api${path}`, { method, headers: asGrist, body: body ? JSON.stringify(body) : undefined })
    .then((r) => r.json() as Promise<any>);
  /** The direct users of a workspace of erin, herself apart: the teams of a drive do not show there */
  const direct = async (id: number) => Object.fromEntries((await request(`/workspaces/${id}/access`)).users
    .filter((u: any) => u.access && u.email !== ERIN).map((u: any) => [u.email, u.access]));
  return { who: erin, request, direct };
};
/** The workspaces bob is listed in his own personal site, by id */
const listedToBob = async () => Object.fromEntries((await bob
  .request(`${GRIST}/o/docs/api/orgs/current/workspaces`, { headers: asGrist })
  .then((r) => r.json() as Promise<any[]>)).map((w) => [w.id, w.access]));
const changes = (sharingId: string, s: number, body: { add?: string[], remove?: string[] }) =>
  admin("POST", "/grants/members/", {
    source_kind: "shared_drive", source_id: sharingId, at: at(s),
    add: body.add?.map((email) => ({ email })), remove: body.remove?.map((email) => ({ email })),
  });
const reading = (sharingId: string, s: number, readOnly: boolean) => admin("PUT", "/grants/members/", {
  source_kind: "shared_drive", source_id: sharingId, as_of: at(s), members: [{ email: BOB, read_only: readOnly }],
});

test("a member of a drive without organization sees its workspace, and nothing else of the site of its owner", async () => {
  const name = `only-${run}`;
  const erin = await erinsSite();
  const other = await erin.request("/orgs/current/workspaces", { name: `Private ${run}` });
  const doc = await erin.request(`/workspaces/${other}/docs`, { name: `Private ${run}` });
  const id = (await solo(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ERIN, BOB, ALICE, `third-${run}@grist-drive.test`]);
  const listed = await listedToBob();
  assert.equal(listed[id], "editors");
  assert.equal(Object.keys(await erin.direct(id)).length, 3);
  assert.equal(listed[other], undefined);
  assert.equal(await docOf(bob, doc), null);
});

test("the direct access of a member follows her role and her removal, whatever the order of the events", async () => {
  const name = `roles-${run}`;
  const erin = await erinsSite();
  const id = (await solo(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ERIN, BOB]);
  assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
  await reading(name, 2, true);
  assert.deepEqual(await erin.direct(id), { [BOB]: "viewers" });
  // A list read before the last one changes nothing
  await reading(name, 1, false);
  assert.deepEqual(await erin.direct(id), { [BOB]: "viewers" });
  await reading(name, 3, false);
  assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
  await changes(name, 5, { remove: [BOB] });
  assert.deepEqual(await erin.direct(id), {});
  await changes(name, 4, { add: [BOB] });
  await changes(name, 5, { remove: [BOB] });
  assert.deepEqual(await erin.direct(id), {});
  assert.equal((await listedToBob())[id], undefined);
});

test("the owner of a drive listed among its readers keeps her role on its workspace", async () => {
  const name = `owner-reads-${run}`;
  const erin = await erinsSite();
  const id = (await solo(name, 1)).body.workspace_id;
  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: name, as_of: at(1), members: [{ email: ERIN, read_only: true }, { email: BOB }],
  })).status, 200);
  assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
  assert.equal((await erin.request(`/workspaces/${id}`)).access, "owners");
  await membersOfDrive(name, 2, []);
  assert.equal((await erin.request(`/workspaces/${id}`)).access, "owners");
  assert.deepEqual(await erin.direct(id), {});
});

test("the end of a drive and its trash take the direct accesses off, and a late list of members gives none back", async () => {
  const erin = await erinsSite();
  for (const [name, reason] of [[`ended-${run}`, "revoked"], [`binned-${run}`, "trashed"]]) {
    const id = (await solo(name, 1)).body.workspace_id;
    await membersOfDrive(name, 1, [ERIN, BOB]);
    assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
    await remove(name, 3, false, "erin", reason);
    assert.deepEqual(await erin.direct(id), {}, reason);
    // Older and newer than the end, and the creation delivered again
    await membersOfDrive(name, 2, [ERIN, BOB]);
    await membersOfDrive(name, 4, [ERIN, BOB]);
    await solo(name, 1);
    assert.deepEqual(await erin.direct(id), {}, reason);
    assert.equal((await listedToBob())[id], undefined, reason);
  }
});

test("a drive whose members are not direct users of its workspace yet catches up at its next state", async () => {
  const name = `catch-up-${run}`;
  const erin = await erinsSite();
  const id = (await solo(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ERIN, BOB]);
  await erin.request(`/workspaces/${id}/access`, { delta: { users: { [BOB]: null } } }, "PATCH");
  assert.deepEqual(await erin.direct(id), {});
  await solo(name, 2);
  assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
});

/** A document bob made in the drive `from`, of which `alsoOwner` is a direct owner too, moved to `to` once he left */
const leftBehind = async (from: string, to: string, alsoOwner?: string, cut = false) => {
  const fromId = (await drive(from, 1)).body.workspace_id;
  await membersOfDrive(from, 1, [ALICE, BOB]);
  const doc = (await api(bob, "POST", `/api/workspaces/${fromId}/docs`, { name: from })).body as string;
  if (alsoOwner) {
    const delta = { users: { [alsoOwner]: "owners" } };
    assert.equal((await api(bob, "PATCH", `/api/docs/${doc}/access`, { delta })).status, 200);
  }
  if (cut) {
    const delta = { maxInheritedRole: null };
    assert.equal((await api(bob, "PATCH", `/api/docs/${doc}/access`, { delta })).status, 200);
  }
  const pointer = (await events.events((e) => e.data?.id === doc)).find((e) => e.data?.id === doc)!.data.placement;
  assert.equal((await landed({ id: doc, proof: pointer.proof }, from)).status, 201);
  await membersOfDrive(from, 2, [ALICE]);
  await membersOfDrive(to, 2, [ALICE]);
  assert.equal((await admin("POST", `/documents/${doc}/gestures/apply/`, {
    field: "move", as_of: at(20), left: from, arrived: { source_id: to, owner_instance: INSTANCE("alice") },
  })).status, 200);
  return doc;
};

test("a document left behind before the drive it moved to has its workspace enters it once it has one", async () => {
  const from = `early-move-${run}`;
  const to = `${from}-to`;
  const doc = await leftBehind(from, to, ERIN);
  const toId = (await drive(to, 30)).body.workspace_id;
  assert.deepEqual((await remove(from, 31, true)).body, { state: "destroyed" });
  assert.equal((await docOf(alice, doc))?.workspace.id, toId);
});

test("a document cut from its workspace, with an owner outside the drive, still moves to another drive", async () => {
  const from = `cut-move-${run}`;
  const to = `${from}-to`;
  await drive(to, 1);
  const doc = await leftBehind(from, to, ERIN, true);
  assert.equal(await docOf(bob, doc), null);
});

test("a document Grist does not let into a drive of another site goes with the drive it left", async () => {
  const from = `kept-out-${run}`;
  const to = `${from}-to`;
  const toId = (await solo(to, 1)).body.workspace_id;
  const doc = await leftBehind(from, to);
  await solo(to, 2);
  assert.notEqual((await docOf(alice, doc))?.workspace.id, toId);
  assert.deepEqual((await remove(from, 31, true)).body, { state: "destroyed" });
  assert.equal(await docOf(alice, doc), null);
});

test("a root back from the trash told late about an earlier drive finds nothing to restore", async () => {
  const name = `late-restore-${run}`;
  const id = (await drive(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ALICE]);
  await remove(name, 2);
  const again = await admin("PUT", `/drives/${name}-again/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, owner_email: ALICE, name, root_id: `${name}-root`,
    at: at(4),
  });
  assert.equal(again.body.workspace_id, id);
  await membersOfDrive(`${name}-again`, 4, [ALICE, BOB]);
  assert.deepEqual(await restore(name, 3), { status: 410, body: { reason: "purged" } });
  assert.equal((await api(bob, "GET", `/api/workspaces/${id}`)).body.access, "editors");
});

test("a personal site that refuses to share its workspace keeps the teams, the lower roles and the removals", async () => {
  const name = `refusing-${run}`;
  const erin = await erinsSite();
  const id = (await solo(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ERIN, BOB]);
  const doc = await erin.request(`/workspaces/${id}/docs`, { name });
  const db = database();
  // Not the default product: an installation may set one that limits workspace sharing, as `personalFree` does
  const plan = (product: string) => db.run(`UPDATE billing_accounts SET product_id =
    (SELECT id FROM products WHERE name = '${product}') WHERE id = (SELECT o.billing_account_id FROM workspaces w
      JOIN orgs o ON o.id = w.org_id WHERE w.id = ${id})`);
  try {
    await plan("personalFree");
    assert.equal((await admin("PUT", "/grants/members/", { source_kind: "shared_drive", source_id: name, as_of: at(2),
      members: [{ email: ERIN }, { email: BOB, read_only: true }, { email: ALICE }] })).status, 200);
    assert.deepEqual(await erin.direct(id), { [BOB]: "viewers" });
    assert.equal((await docOf(alice, doc))?.access, "editors");
    assert.equal((await changes(name, 3, { add: [`late-${run}@grist-drive.test`], remove: [BOB] })).status, 200);
    assert.deepEqual(await erin.direct(id), {});
    assert.equal(await docOf(bob, doc), null);
    assert.equal((await solo(name, 4)).status, 200);
  } finally {
    await plan("Free");
    db.close();
  }
});

test("the owner of a drive listed at another e-mail of her account does not stop its members", async () => {
  const name = `alias-${run}`;
  const alias = `erin-${run}@alias.test`;
  const erin = await erinsSite();
  const id = (await solo(name, 1)).body.workspace_id;
  const db = database();
  try {
    await db.run(`INSERT INTO logins (user_id, email, display_email)
      SELECT user_id, '${alias}', '${alias}' FROM logins WHERE email = '${ERIN}'`);
    assert.equal((await membersOfDrive(name, 1, [alias, BOB])).status, 200);
  } finally {
    await db.run(`DELETE FROM logins WHERE email = '${alias}'`);
    db.close();
  }
  assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
});

test("a document left in a person's drive enters another person's drive", async () => {
  const from = `mine-${run}`;
  const to = `theirs-${run}`;
  const erin = await erinsSite();
  const fromId = (await solo(from, 1)).body.workspace_id;
  await membersOfDrive(from, 1, [ERIN, BOB]);
  const mine = (path: string, method: string, body: unknown) => bob.request(`${GRIST}/o/docs/api${path}`,
    { method, headers: asGrist, body: JSON.stringify(body) });
  const doc = (await (await mine(`/workspaces/${fromId}/docs`, "POST", { name: from })).json()) as string;
  // The owner of the drive it moves to is a direct owner of it
  assert.equal((await mine(`/docs/${doc}/access`, "PATCH", { delta: { users: { [ALICE]: "owners" } } })).status, 200);
  const pointer = (await events.events((e) => e.data?.id === doc)).find((e) => e.data?.id === doc)!.data.placement;
  assert.equal((await landed({ id: doc, proof: pointer.proof }, from)).status, 201);
  await membersOfDrive(from, 2, [ERIN]);
  await membersOfDrive(to, 2, [ALICE]);
  assert.equal((await admin("POST", `/documents/${doc}/gestures/apply/`, {
    field: "move", as_of: at(20), left: from, arrived: { source_id: to, owner_instance: INSTANCE("alice") },
  })).status, 200);
  const made = await admin("PUT", `/drives/${to}/`, {
    instance: `https://${INSTANCE("alice")}/`, owner_email: ALICE, name: to, root_id: `${to}-root`, at: at(30),
  });
  assert.equal((await docOf(alice, doc))?.workspace.id, made.body.workspace_id);
  assert.equal(await docOf(erin.who, doc), null);
});

/** Everything a drive may still send: its members, its ends, the return of its root, its destruction */
const tellItAll = async (name: string, owner: string) => {
  const instance = `https://${INSTANCE(owner)}/`;
  await membersOfDrive(name, 6, []);
  await remove(name, 6, false, owner, "revoked");
  await remove(name, 7, false, owner);
  const restored = await admin("POST", `/drives/${name}/restore`, { instance, at: at(8) });
  assert.deepEqual(restored, { status: 410, body: { reason: "purged" } });
  assert.equal((await remove(name, 9, true, owner)).status, 200);
};

test("a drive told after a newer one on its root gets no workspace, in the personal site of an owner", async () => {
  const name = `newer-solo-${run}`;
  const erin = await erinsSite();
  const id = (await solo(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ERIN, BOB]);
  const doc = await erin.request(`/workspaces/${id}/docs`, { name });
  // At the same date, the drive in place keeps its workspace
  for (const [earlier, s] of [[`${name}-same`, 1], [`${name}-before`, 0]] as const) {
    // Its members come before its state
    await membersOfDrive(earlier, s, [ALICE]);
    assert.deepEqual((await solo(earlier, s, `${name}-root`)).body, { state: "removed", workspace_id: null });
    await tellItAll(earlier, "erin");
  }
  assert.deepEqual((await admin("GET", `/drives/${name}/`)).body, { sharing_id: name, workspace_id: id, state: "live" });
  assert.equal((await docOf(bob, doc))?.workspace.id, id);
  assert.deepEqual(await erin.direct(id), { [BOB]: "editors" });
  assert.equal(await docOf(alice, doc), null);
});

for (const [site, owner, ownerEmail] of [["a team site", "alice", ALICE], ["the site of an organization", ACME, undefined]]) {
  test(`a drive told after a newer one on its root gets no workspace, in ${site}`, async () => {
    const name = `newer-${owner}-${run}`;
    const state = (sharingId: string, s: number) => admin("PUT", `/drives/${sharingId}/`, {
      instance: `https://${INSTANCE(owner!)}/`, organization_id: ACME, owner_email: ownerEmail, name,
      root_id: `${name}-root`, at: at(s),
    });
    const id = (await state(name, 1)).body.workspace_id;
    await membersOfDrive(name, 1, [ALICE, BOB]);
    const doc = (await api(bob, "POST", `/api/workspaces/${id}/docs`, { name })).body as string;
    const erin = (await erinsSite()).who;
    for (const [earlier, s] of [[`${name}-same`, 1], [`${name}-before`, 0]] as const) {
      await membersOfDrive(earlier, s, [ERIN]);
      assert.deepEqual((await state(earlier, s)).body, { state: "removed", workspace_id: null });
      await tellItAll(earlier, owner!);
    }
    assert.deepEqual((await admin("GET", `/drives/${name}/`)).body, { sharing_id: name, workspace_id: id, state: "live" });
    const kept = await docOf(bob, doc);
    assert.deepEqual([kept?.workspace.id, kept?.access], [id, "owners"]);
    assert.equal(await docOf(erin, doc), null);
  });
}

test("a root shared again takes the workspace of an earlier drive whose last news are more recent", async () => {
  const name = `newer-news-${run}`;
  const id = (await drive(name, 1)).body.workspace_id;
  await rename(name, 5, "Told late");
  assert.equal(await sharedAgain(name, 3), id);
  await drive(name, 7);
  assert.equal((await admin("GET", `/drives/${name}-again/`)).body.workspace_id, id);
});

test("a drive is as old as its earliest state, whenever it comes", async () => {
  const name = `made-late-${run}`;
  const id = (await drive(name, 5)).body.workspace_id;
  // Its creation comes after a later state of it
  await drive(name, 1);
  assert.equal(await sharedAgain(name, 3), id);
});

/**
 * A drive in the site of acme, recorded without owner_email, with a document made by each of its two members. It lies on
 * the organization instance (slug: the id of the organization) unless `owner` is a person.
 */
const orgDrive = async (name: string, owner = ACME, orgDriveField?: unknown) => {
  // The state of the drive as the side service gives it, with the `org_drive` of the stack when it sends it
  const state = (s: number, field?: unknown) => admin("PUT", `/drives/${name}/`, {
    instance: `https://${INSTANCE(owner)}/`, organization_id: ACME, name, root_id: `${name}-root`, at: at(s),
    org_drive: field,
  });
  const made = await state(1, orgDriveField);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const ws = made.body.workspace_id as number;
  const docs: string[] = [];
  for (const who of [alice, bob]) {
    docs.push((await api(who, "POST", `/api/workspaces/${ws}/docs`, { name })).body);
  }
  assert.equal((await docOf(alice, docs[1]))?.workspace.id, ws);
  const ok = async (sent: Promise<{ status: number }>) => assert.equal((await sent).status, 200);
  return {
    ws,
    docs,
    stated: (s: number, field?: unknown) => ok(state(s, field)),
    // The end of a drive as its state tells it: the removal carries the kind too, after the emptied list
    ended: (s: number, field: boolean) => ok(admin("POST", `/drives/${name}/remove`,
      { instance: `https://${INSTANCE(owner)}/`, at: at(s), reason: "revoked", org_drive: field })),
    revoked: (s: number) => ok(remove(name, s, false, owner, "revoked")),
    trashed: (s: number) => ok(remove(name, s, false, owner)),
    destroyed: (s: number) => ok(remove(name, s, true, owner)),
    emptied: (s: number) => ok(membersOfDrive(name, s, [])),
    // One member.removed each
    cascade: async (s: number) => {
      for (const email of [ALICE, BOB]) {
        await ok(admin("POST", "/grants/members/",
          { source_kind: "shared_drive", source_id: name, at: at(s), remove: [{ email }] }));
      }
    },
    restored: (s: number) => ok(admin("POST", `/drives/${name}/restore`,
      { instance: `https://${INSTANCE(owner)}/`, at: at(s) })),
    state: async () => (await admin("GET", `/drives/${name}/`)).body.state as string,
  };
};

/** What Grist records of the kind of a drive: "t" of an organization, "f" of a person */
const kindOf = async (name: string) => {
  const db = database();
  try {
    return (await db.run(`SELECT of_organization FROM twake_drives WHERE sharing_id = '${name}'`))[0];
  } finally {
    db.close();
  }
};

/** Nobody of the drive reaches its documents, in the trash or not, and none has an access of her own on them */
const assertNobodyReaches = async (docs: string[]) => {
  for (const id of docs) {
    for (const who of [alice, bob]) {
      assert.equal(await docOf(who, id), null);
      assert.equal(await docOf(who, `${id}?showRemoved=1`), null);
    }
  }
  const db = database();
  try {
    assert.deepEqual(await db.run(`SELECT l.email FROM acl_rules a JOIN group_users g ON g.group_id = a.group_id
      JOIN logins l ON l.user_id = g.user_id WHERE a.doc_id IN ('${docs.join("','")}') AND l.email IN ('${ALICE}', '${BOB}')`),
    []);
  } finally {
    db.close();
  }
};

/** The workspace of each document, gone with it, and whether that workspace is in the trash */
const kept = async (ws: number, docs: string[]) => {
  const db = database();
  try {
    return {
      docs: await db.run(`SELECT workspace_id FROM docs WHERE id IN ('${docs.join("','")}')`),
      trashed: (await db.run(`SELECT removed_at IS NOT NULL FROM workspaces WHERE id = ${ws}`))[0] === "t",
    };
  } finally {
    db.close();
  }
};
const both = (ws: number) => [`${ws}`, `${ws}`];

test("an organization drive that ends leaves its documents to nobody, whatever message comes first", async () => {
  const orders = [["revoked", "emptied"], ["emptied", "revoked"], ["cascade", "revoked", "emptied"],
    ["cascade", "emptied", "revoked"], ["revoked", "cascade", "emptied"]] as const;
  for (const [i, order] of orders.entries()) {
    const d = await orgDrive(`ended-${i}-${run}`);
    for (const [s, step] of order.entries()) {
      await d[step](s + 2);
      // Whichever comes first is enough on its own
      await assertNobodyReaches(d.docs);
    }
    assert.deepEqual(await kept(d.ws, d.docs), { docs: both(d.ws), trashed: false }, order.join(", "));
  }
});

test("the workspace of an ended organization drive follows its folder: trash, restoration, destruction", async () => {
  const d = await orgDrive(`ended-trash-${run}`);
  await d.revoked(2);
  await d.emptied(3);
  await d.trashed(4);
  await d.trashed(4);
  assert.deepEqual(await kept(d.ws, d.docs), { docs: both(d.ws), trashed: true });
  await assertNobodyReaches(d.docs);
  // The removals keep what was recorded when the drive was made
  assert.equal(await kindOf(`ended-trash-${run}`), "t");
  // Out of the trash, for nobody: the drive has no owner, and no member comes back
  await d.restored(5);
  await d.restored(5);
  await d.trashed(4);
  assert.deepEqual(await kept(d.ws, d.docs), { docs: both(d.ws), trashed: false });
  assert.equal(await d.state(), "revoked");
  await assertNobodyReaches(d.docs);
  await d.trashed(6);
  await d.destroyed(7);
  await d.destroyed(7);
  await d.revoked(8);
  assert.equal((await admin("POST", `/drives/ended-trash-${run}/restore`,
    { instance: `https://${INSTANCE(ACME)}/`, at: at(9) })).status, 409);
  assert.equal(await d.state(), "destroyed");
  assert.deepEqual((await kept(d.ws, d.docs)).docs, []);
});

test("an organization drive whose folder is trashed before any other message leaves its documents to nobody", async () => {
  const d = await orgDrive(`ended-trash-first-${run}`);
  await d.trashed(2);
  await assertNobodyReaches(d.docs);
  await d.emptied(3);
  await d.revoked(4);
  assert.deepEqual(await kept(d.ws, d.docs), { docs: both(d.ws), trashed: true });
  await d.restored(5);
  await assertNobodyReaches(d.docs);
});

test("an organization drive has no owner, whatever e-mail its messages carry", async () => {
  for (const first of ["revoked", "emptied"] as const) {
    const name = `ownerful-${first}-${run}`;
    const d = await orgDrive(name);
    assert.equal((await admin("PUT", `/drives/${name}/`, { instance: `https://${INSTANCE(ACME)}/`,
      organization_id: ACME, owner_email: ALICE, name, root_id: `${name}-root`, at: at(2) })).status, 200);
    await d[first](3);
    await assertNobodyReaches(d.docs);
    await d.trashed(4);
    await d.restored(5);
    await assertNobodyReaches(d.docs);
    assert.ok([403, 404].includes((await api(alice, "GET", `/api/workspaces/${d.ws}`)).status));
  }
});

test("a drive of a person recorded without owner_email is not treated as one of an organization", async () => {
  const name = `person-${run}`;
  const d = await orgDrive(name, "alice");
  const docs = { alices: d.docs[0], bobs: d.docs[1] };
  await d.revoked(2);
  await assertOwnedByAlice(docs);
  await d.trashed(3);
  await d.restored(4);
  await assertOwnedByAlice(docs);
  assert.equal(await kindOf(name), "f");
});

// The end of a drive as the side service sends it: the empty list of its members, then its removal
test("an emptied drive of a person recorded without owner_email finds its owner by her instance", async () => {
  const d = await orgDrive(`person-ended-${run}`, "alice");
  await d.emptied(2);
  await d.revoked(3);
  assert.equal((await docOf(alice, d.docs[0]))?.access, "owners");
  // Bob left the drive: he loses what he made
  assert.equal(await docOf(bob, d.docs[1]), null);
});

test("a member who leaves a drive still shared loses what she made, though its owner is unknown", async () => {
  const name = `unknown-leave-${run}`;
  const d = await orgDrive(name, "nobody");
  assert.equal((await admin("POST", "/grants/members/",
    { source_kind: "shared_drive", source_id: name, at: at(2), remove: [{ email: BOB }] })).status, 200);
  assert.equal(await docOf(bob, d.docs[1]), null);
  assert.equal((await docOf(alice, d.docs[0]))?.access, "owners");
});

/** Alice owns the document she made */
const assertAliceOwns = async (docs: string[]) => assert.equal((await docOf(alice, docs[0]))?.access, "owners");

test("the org_drive of the stack gives the kind of a drive, whatever its instance says", async () => {
  // Read: an organization, on an instance that does not look like one
  const read = await orgDrive(`field-org-${run}`, "alice", true);
  assert.equal(await kindOf(`field-org-${run}`), "t");
  await read.revoked(2);
  await assertNobodyReaches(read.docs);
  // Contradiction, at the creation and after a derived kind: a person, on the organization instance
  for (const name of [`field-person-${run}`, `field-corrected-${run}`]) {
    const made = name.startsWith("field-person");
    const d = await orgDrive(name, ACME, made ? false : undefined);
    assert.equal(await kindOf(name), made ? "f" : "t");
    await d.stated(2, false);
    assert.equal(await kindOf(name), "f");
    await d.revoked(3);
    await assertAliceOwns(d.docs);
  }
});

test("without org_drive, the kind is derived from the instance when the drive is made", async () => {
  await orgDrive(`derived-org-${run}`);
  assert.equal(await kindOf(`derived-org-${run}`), "t");
  await orgDrive(`derived-person-${run}`, "alice");
  assert.equal(await kindOf(`derived-person-${run}`), "f");
});

test("an org_drive that is not a boolean is refused", async () => {
  const name = `malformed-${run}`;
  await orgDrive(name);
  const sent = { instance: `https://${INSTANCE(ACME)}/`, at: at(2) };
  for (const org_drive of ["yes", null]) {
    assert.equal((await admin("PUT", `/drives/${name}/`,
      { ...sent, organization_id: ACME, name, root_id: `${name}-root`, org_drive })).status, 400);
    assert.equal((await admin("POST", `/drives/${name}/remove`, { ...sent, reason: "revoked", org_drive })).status, 400);
  }
  assert.equal(await kindOf(name), "t");
  assert.equal((await admin("GET", `/drives/${name}/`)).body.state, "live");
});

test("an ended state carries the kind of the drive to its removal", async () => {
  const name = `ended-stated-${run}`;
  const d = await orgDrive(name, "alice");
  await d.emptied(2);
  await d.ended(3, true);
  await assertNobodyReaches(d.docs);
  assert.equal(await kindOf(name), "t");
});

test("an empty list of members does not end an organization drive", async () => {
  const d = await orgDrive(`not-ended-${run}`);
  await d.emptied(2);
  assert.equal(await d.state(), "live");
  assert.deepEqual(await kept(d.ws, d.docs), { docs: both(d.ws), trashed: false });
});

/** The list of an ended drive of a person, as the side service gives it: no member, and its owner */
const endedOwnedBy = (name: string, s: number, email: string) => admin("PUT", "/grants/members/",
  { source_kind: "shared_drive", source_id: name, as_of: at(s), members: [], owner: { email } });
const entryOf = async (email: string, id: string) =>
  (await admin("POST", "/entry-points/", { people: [email], within: id })).body.results[email].entry_points[0];

test("the owner of an ended drive of a person gets an access of her own to what was in it, once", async () => {
  const name = `ended-own-${run}`;
  // Documents of bob in the drive and in no workspace: alice reaches them through its teams only
  const [doc] = await pendingDocs(name, bob, "bob");
  assert.equal((await entryOf(ALICE, doc)).in_drive, true);
  assert.equal((await endedOwnedBy(name, 3, ALICE)).status, 200);
  const { role, in_drive } = await entryOf(ALICE, doc);
  assert.deepEqual({ role, in_drive }, { role: "editor", in_drive: false });
  // She loses it: neither the same state again, an older one nor a newer one gives it back
  assert.equal((await bob.request(`${GRIST}/o/docs/api/docs/${doc}/access`,
    { method: "PATCH", headers: asGrist, body: JSON.stringify({ delta: { users: { [ALICE]: null } } }) })).status, 200);
  for (const s of [3, 2, 4]) {
    await endedOwnedBy(name, s, ALICE);
    assert.equal(await docOf(alice, doc), null, `state ${s}`);
  }
});

test("the owner named by the ended state gets what a member made in a drive recorded without her", async () => {
  const name = `ended-named-${run}`;
  const docs = await unnamedDrive(name, "nobody");
  assert.equal((await docOf(bob, docs.bobs))?.access, "owners");
  assert.equal((await endedOwnedBy(name, 2, ALICE)).status, 200);
  assert.equal((await docOf(alice, docs.bobs))?.access, "owners");
  // decisions.md, 2026-12-26: a member who loses a drive loses the documents she made in its workspace
  assert.equal(await docOf(bob, docs.bobs), null);
});

test("an owner named with an organization drive is ignored", async () => {
  const name = `ended-org-owner-${run}`;
  const d = await orgDrive(name);
  assert.equal((await endedOwnedBy(name, 2, ALICE)).status, 200);
  await assertNobodyReaches(d.docs);
});

/** What the side service sends for the ended state of a drive of a person: the list, then the removal */
const endedState = async (name: string, s: number, instance = "nobody") => {
  assert.equal((await endedOwnedBy(name, s, ALICE)).status, 200);
  assert.equal((await remove(name, s, false, instance, "revoked")).status, 200);
};

test("the owner of an ended drive keeps what a member made, and a document he brought in, after its removal", async () => {
  const name = `ended-rows-${run}`;
  const ws = (await drive(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const made = (await api(bob, "POST", `/api/workspaces/${ws}/docs`, { name })).body as string;
  // Made by bob in his personal site, then moved into the drive
  const home = (await (await bob.request(`${GRIST}/o/docs/api/orgs/current/workspaces`, { headers: asGrist })).json() as any[])
    .find((w) => w.name === "Home").id;
  const moved = await (await bob.request(`${GRIST}/o/docs/api/workspaces/${home}/docs`,
    { method: "POST", headers: asGrist, body: JSON.stringify({ name }) })).json() as string;
  assert.equal((await admin("POST", `/documents/${moved}/gestures/apply/`, {
    field: "move", as_of: at(1), author_instance: INSTANCE("bob"),
    arrived: { source_id: name, owner_instance: INSTANCE("alice"), name: "Drive" },
  })).status, 200);
  assert.equal((await docOf(alice, moved))?.access, "editors");
  assert.equal((await remove(name, 2, false, "alice", "revoked")).status, 200);
  await endedState(name, 3, "alice");
  assert.equal((await docOf(alice, made))?.access, "owners");
  assert.equal((await docOf(alice, moved))?.access, "editors");
  assert.equal(await docOf(bob, made), null);
});

test("the owner nothing named at the removal of her drive gets its documents from the ended state, once", async () => {
  for (const before of ["revoked", "left", "trashed"] as const) {
    const name = `ended-unknown-${before}-${run}`;
    const d = await orgDrive(name, "nobody");
    if (before === "left") {
      assert.equal((await admin("POST", "/grants/members/",
        { source_kind: "shared_drive", source_id: name, at: at(2), remove: [{ email: BOB }] })).status, 200);
    }
    assert.equal((await remove(name, 3, false, "nobody", before === "trashed" ? "trashed" : "revoked")).status, 200);
    await endedState(name, 4);
    const hers = before === "trashed" ? `${d.docs[1]}?showRemoved=1` : d.docs[1];
    assert.equal((await docOf(alice, hers))?.access, "owners", before);
    assert.equal(await docOf(bob, hers), null, before);
    if (before === "trashed") { continue; }
    // What she shares after the end stays, whatever state comes again
    assert.equal((await api(alice, "PATCH", `/api/docs/${d.docs[1]}/access`,
      { delta: { users: { [BOB]: "viewers" } } })).status, 200);
    for (const s of [4, 2, 5]) { await endedState(name, s); }
    assert.equal((await docOf(bob, d.docs[1]))?.access, "viewers", before);
  }
});

test("an owner no list ever named gets the documents of her ended drive from its state, once", async () => {
  // drive.removed arrives before the ended state, or is lost
  for (const removal of ["told", "lost"] as const) {
    const name = `ended-unlisted-${removal}-${run}`;
    const made = await admin("PUT", `/drives/${name}/`, {
      instance: `https://${INSTANCE("nobody")}/`, organization_id: ACME, name, root_id: `${name}-root`, at: at(1),
    });
    await membersOfDrive(name, 1, [BOB]);
    const doc = (await api(bob, "POST", `/api/workspaces/${made.body.workspace_id}/docs`, { name })).body as string;
    assert.equal((await admin("POST", "/grants/members/",
      { source_kind: "shared_drive", source_id: name, at: at(2), remove: [{ email: BOB }] })).status, 200);
    assert.equal(await docOf(alice, doc), null);
    if (removal === "told") { assert.equal((await remove(name, 3, false, "nobody", "revoked")).status, 200); }
    await endedState(name, 4);
    assert.equal((await docOf(alice, doc))?.access, "owners", removal);
    assert.equal(await docOf(bob, doc), null, removal);
    assert.equal((await api(alice, "PATCH", `/api/docs/${doc}/access`,
      { delta: { users: { [BOB]: "viewers" } } })).status, 200);
    for (const s of [4, 2, 5]) { await endedState(name, s); }
    assert.equal((await docOf(bob, doc))?.access, "viewers", removal);
  }
});

test("the kind of an organization drive that arrives after its removal takes its accesses off", async () => {
  for (const reason of ["revoked", "trashed"] as const) {
    const name = `late-kind-${reason}-${run}`;
    const d = await orgDrive(name, "nobody");
    assert.equal((await remove(name, 2, false, "nobody", reason)).status, 200);
    await d.ended(3, true);
    await assertNobodyReaches(d.docs);
  }
  // With an owner_email recorded, she had been given the workspace
  const name = `late-kind-owner-${run}`;
  const ws = (await drive(name, 1)).body.workspace_id;
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const doc = (await api(bob, "POST", `/api/workspaces/${ws}/docs`, { name })).body as string;
  assert.equal((await remove(name, 2, false, "alice", "revoked")).status, 200);
  assert.equal((await docOf(alice, doc))?.access, "owners");
  assert.equal((await admin("POST", `/drives/${name}/remove`,
    { instance: `https://${INSTANCE("alice")}/`, at: at(3), reason: "revoked", org_drive: true })).status, 200);
  await assertNobodyReaches([doc]);
});

/** Opens the public link of a document */
const open = async (doc: string, by = bob) => assert.equal((await api(by, "PATCH", `/api/docs/${doc}/access`,
  { delta: { users: { "everyone@getgrist.com": "editors" } } })).status, 200);
/** Whether someone without an account reaches a document */
const reached = async (doc: string) =>
  (await new Browser().request(`${GRIST}/o/${domain}/api/docs/${doc}`, { headers: asGrist })).status === 200;

test("the end of an organization drive closes the public links of its documents, for good", async () => {
  for (const end of ["revoked", "trashed"] as const) {
    const d = await orgDrive(`ended-public-${end}-${run}`);
    await open(d.docs[1]);
    assert.ok(await reached(d.docs[1]));
    await d[end](2);
    if (end === "trashed") { await d.restored(3); }
    assert.equal(await reached(d.docs[1]), false, end);
  }
  // The link of a drive of a person is the choice of whoever made it
  const d = await orgDrive(`person-public-${run}`, "alice");
  await open(d.docs[1]);
  await d.revoked(2);
  assert.ok(await reached(d.docs[1]));
});

/** A form published by bob on a document, as Publish in Grist makes it: what its link shows, and an answer sent by it */
const publishForm = async (doc: string, by = bob) => {
  const apply = async (actions: unknown[]) => {
    const done = await api(by, "POST", `/api/docs/${doc}/apply`, actions);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return done.body.retValues;
  };
  const [table] = await apply([["AddTable", "Answers", [{ id: "Q" }]]]);
  const [form] = await apply([["CreateViewSection", table.id, 0, "form", null, null]]);
  const [share] = await apply([["AddRecord", "_grist_Shares", null, { linkId: `form-${doc}`, options: '{"publish": true}' }]]);
  const page = (await api(by, "GET", `/api/docs/${doc}/tables/_grist_Pages/records`)).body.records
    .find((p: any) => p.fields.viewRef === form.viewRef).id;
  await apply([["UpdateRecord", "_grist_Pages", page, { shareRef: share }],
    ["UpdateRecord", "_grist_Views_section", form.sectionRef, { shareOptions: '{"publish": true, "form": true}' }]]);
  const session = database();
  const [key] = await session.run(`SELECT key FROM shares WHERE doc_id = '${doc}' AND link_id = 'form-${doc}'`);
  session.close();
  const byLink = (path: string, init?: RequestInit) => new Browser().request(`${GRIST}/o/${domain}/api/docs/s.${key}${path}`,
    { headers: asGrist, ...init });
  return {
    // As Grist keeps it in its home database, from the document: what a document out of reach still says
    published: async () => {
      const db = database();
      const [options] = await db.run(`SELECT options FROM shares WHERE key = '${key}'`);
      db.close();
      return Boolean(JSON.parse(options).publish);
    },
    shown: async () => (await byLink(`/forms/${form.sectionRef}`)).status,
    answered: async () => (await byLink("/tables/Answers/records",
      { method: "POST", body: JSON.stringify({ records: [{ fields: { Q: "oui" } }] }) })).status,
  };
};

test("the end of an organization drive unpublishes the forms of its documents, those in the trash too", async () => {
  for (const end of ["revoked", "trashed"] as const) {
    const d = await orgDrive(`ended-form-${end}-${run}`);
    const form = await publishForm(d.docs[1]);
    assert.deepEqual([await form.shown(), await form.answered()], [200, 200], end);
    // A document in the trash of Grist would come back with its form
    const binned = await publishForm(d.docs[0], alice);
    assert.equal((await api(alice, "POST", `/api/docs/${d.docs[0]}/remove`)).status, 200);
    assert.ok(await binned.published());
    await d[end](2);
    if (end === "trashed") { await d.restored(3); }
    assert.notEqual(await form.shown(), 200, end);
    assert.notEqual(await form.answered(), 200, end);
    assert.equal(await binned.published(), false, end);
  }
  // The form of a drive of a person is the choice of whoever made it
  const d = await orgDrive(`person-form-${run}`, "alice");
  const form = await publishForm(d.docs[1]);
  await d.revoked(2);
  assert.deepEqual([await form.shown(), await form.answered()], [200, 200]);
});

test("a live organization drive whose list becomes empty keeps its forms published", async () => {
  const d = await orgDrive(`emptied-form-${run}`);
  const form = await publishForm(d.docs[1]);
  await d.emptied(2);
  assert.equal(await form.shown(), 200);
});

test("a drive.restored on a live organization drive ends it", async () => {
  const d = await orgDrive(`restored-live-${run}`);
  await d.stated(5);
  await d.restored(6);
  assert.equal(await d.state(), "revoked");
  await assertNobodyReaches(d.docs);
});

test("a drive.restored older than what is known of a live organization drive takes nothing off", async () => {
  const d = await orgDrive(`restored-stale-${run}`);
  await d.stated(5);
  await d.restored(3);
  assert.equal(await d.state(), "live");
  assert.equal((await docOf(alice, d.docs[0]))?.access, "owners");
  assert.equal((await docOf(bob, d.docs[1]))?.access, "owners");
});

/** A new organization drive on the root of `name`, which bob is not a member of */
const orgSharedAgain = async (name: string, s: number) => {
  const made = await admin("PUT", `/drives/${name}-again/`, {
    instance: `https://${INSTANCE(ACME)}/`, organization_id: ACME, name, root_id: `${name}-root`, at: at(s),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await membersOfDrive(`${name}-again`, s, [ALICE]);
  return made.body.workspace_id as number;
};

/** What the old drive of a root shared again still sends, after the new one has its workspace */
const endLate = async (name: string, d: Awaited<ReturnType<typeof orgDrive>>) => {
  await d.emptied(2);
  await d.ended(2, true);
  assert.deepEqual(await admin("POST", `/drives/${name}/restore`, { instance: `https://${INSTANCE(ACME)}/`, at: at(4) }),
    { status: 410, body: { reason: "purged" } });
};

test("a root shared again before the removal of its old organization drive comes ends the old one only", async () => {
  const name = `org-again-${run}`;
  const d = await orgDrive(name);
  assert.equal(await orgSharedAgain(name, 3), d.ws);
  // The workspace goes on with the new drive: alice reads through it what she made, no longer as its maker
  assert.equal((await docOf(alice, d.docs[0]))?.access, "editors");
  assert.equal(await docOf(bob, d.docs[1]), null);
  const doc = (await api(alice, "POST", `/api/workspaces/${d.ws}/docs`, { name })).body as string;
  await endLate(name, d);
  assert.equal((await docOf(alice, doc))?.access, "owners");
  assert.equal((await docOf(alice, d.docs[0]))?.access, "editors");
  assert.equal((await admin("GET", `/drives/${name}-again/`)).body.state, "live");
});

test("a drive that gets no workspace is recorded with its kind", async () => {
  const cases = [["organization", ACME, undefined, "t"], ["told", "alice", true, "t"], ["person", "alice", undefined, "f"]];
  for (const [label, owner, orgDrive, kind] of cases as [string, string, boolean | undefined, string][]) {
    const name = `unmade-${label}-${run}`;
    const state = (sharingId: string, s: number, field?: boolean) => admin("PUT", `/drives/${sharingId}/`, {
      instance: `https://${INSTANCE(owner)}/`, organization_id: ACME, name, root_id: `${name}-root`, at: at(s),
      org_drive: field,
    });
    await state(name, 1);
    assert.equal((await state(`${name}-earlier`, 0, orgDrive)).body.workspace_id, null);
    assert.equal(await kindOf(`${name}-earlier`), kind, label);
  }
});

test("a drive.restored closes the public links of a live organization drive only when it is newer", async () => {
  for (const [s, stays] of [[3, true], [6, false]] as const) {
    const d = await orgDrive(`restored-link-${s}-${run}`);
    await open(d.docs[1]);
    assert.ok(await reached(d.docs[1]));
    await d.stated(5);
    await d.restored(s);
    assert.equal(await reached(d.docs[1]), stays, `restored at ${s}`);
  }
});

test("a root shared again closes the public links of the old organization drive, not those of the new one", async () => {
  const name = `org-again-link-${run}`;
  const d = await orgDrive(name);
  await open(d.docs[1]);
  assert.equal(await orgSharedAgain(name, 3), d.ws);
  assert.equal(await reached(d.docs[1]), false);
  const doc = (await api(alice, "POST", `/api/workspaces/${d.ws}/docs`, { name })).body as string;
  await open(doc, alice);
  await endLate(name, d);
  assert.ok(await reached(doc));
});

test("a root shared again unpublishes the forms of the old organization drive, and its new drive is made", async () => {
  const name = `org-again-form-${run}`;
  const d = await orgDrive(name);
  const form = await publishForm(d.docs[1]);
  assert.equal(await orgSharedAgain(name, 3), d.ws);
  assert.notEqual(await form.shown(), 200);
});

test("a form the new drive could not unpublish for the old one is done by the next end the old one is told", async () => {
  const name = `org-again-left-${run}`;
  const d = await orgDrive(name);
  assert.equal(await orgSharedAgain(name, 3), d.ws);
  // Published since in the workspace, and queued for the old drive as a failed try leaves it
  const doc = (await api(alice, "POST", `/api/workspaces/${d.ws}/docs`, { name })).body as string;
  const form = await publishForm(doc, alice);
  const db = database();
  await db.run(`INSERT INTO twake_forms_to_close (sharing_id, doc_id) VALUES ('${name}', '${doc}')`);
  db.close();
  await d.ended(2, true);
  assert.notEqual(await form.shown(), 200);
});

test("a drive keeps its public links when an earlier one on its root is told after it", async () => {
  const name = `newer-link-${run}`;
  const d = await orgDrive(name);
  await open(d.docs[1]);
  const told = await admin("PUT", `/drives/${name}-earlier/`, {
    instance: `https://${INSTANCE(ACME)}/`, organization_id: ACME, name, root_id: `${name}-root`, at: at(0),
  });
  assert.equal(told.body.workspace_id, null);
  await tellItAll(`${name}-earlier`, ACME);
  assert.ok(await reached(d.docs[1]));
});

test("a live organization drive whose list becomes empty keeps its public links, and takes its members back", async () => {
  const name = `emptied-live-${run}`;
  const d = await orgDrive(name);
  await open(d.docs[1]);
  await d.emptied(2);
  assert.equal(await d.state(), "live");
  for (const who of [alice, bob]) { assert.equal(await docOf(who, d.docs[0]), null); }
  assert.ok(await reached(d.docs[1]));
  await membersOfDrive(name, 3, [ALICE, BOB]);
  for (const who of [alice, bob]) { assert.equal((await docOf(who, d.docs[0]))?.access, "editors"); }
  assert.ok(await reached(d.docs[1]));
});

/** Who holds each role given on a document or a workspace itself, by e-mail */
const rolesOn = async (on: "doc_id" | "workspace_id", id: string | number) => {
  const db = database();
  try {
    const roles: Record<string, string[]> = { owners: [], editors: [], viewers: [] };
    for (const row of await db.run(`SELECT g.name, l.email FROM acl_rules a JOIN groups g ON g.id = a.group_id
        JOIN group_users gu ON gu.group_id = g.id JOIN logins l ON l.user_id = gu.user_id
        WHERE a.${on} = '${id}' AND g.name IN ('owners', 'editors', 'viewers') ORDER BY 1, 2`)) {
      const [role, email] = row.split("|");
      roles[role].push(email);
    }
    return roles;
  } finally {
    db.close();
  }
};
const holds = async (on: "doc_id" | "workspace_id", id: string | number, role: string, email: string) =>
  (await rolesOn(on, id))[role].includes(email);

const sql = async (query: string) => {
  const db = database();
  try { return await db.run(query); } finally { db.close(); }
};
const accountOf = (email: string) => `(SELECT user_id FROM logins WHERE email = '${email}')`;
const disabled = async (email: string) =>
  (await sql(`SELECT disabled_at IS NOT NULL FROM users WHERE id = ${accountOf(email)}`))[0] === "t";
/** Disabling is global to Grist: each test that disables someone enables her again, whatever happened */
const enableAgain = () => sql(`UPDATE users SET disabled_at = NULL, disabled_reason = NULL
  WHERE id IN (${accountOf(ALICE)}, ${accountOf(BOB)})`);

/** An organization of its own, which people leave and which is deleted, with a drive of alice that both are members of */
const organizationOfItsOwn = async (label: string) => {
  const organization = `${label}-${run}`;
  const sites = `/sites/${organization}/`;
  assert.equal((await admin("PUT", sites, { name: label })).status, 201);
  await admin("POST", `${sites}members/`, { add: [ALICE, BOB], at: at(1) });
  const site = (await admin("GET", sites)).body.domain;
  const name = `${label}-drive-${run}`;
  const made = await admin("PUT", `/drives/${name}/`, { instance: `https://${INSTANCE("alice")}/`,
    organization_id: organization, owner_email: ALICE, name, root_id: `${name}-root`, at: at(1) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await membersOfDrive(name, 1, [ALICE, BOB]);
  const inSite = async (who: Browser, path: string, body?: unknown, method = body ? "POST" : "GET") => {
    const res = await who.request(`${GRIST}/o/${site}${path}`, { method, headers: asGrist, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return {
    organization, sites, site, name, ws: made.body.workspace_id as number, inSite,
    members: (body: object) => admin("POST", `${sites}members/`, body),
    list: (members: string[], s: number) => admin("PUT", `${sites}members/`, { members, as_of: at(s) }),
    siteMembers: async () => (await admin("GET", sites)).body.members as string[],
    // A document made in the drive, shared directly with someone else
    docBy: async (who: Browser, sharedWith: string) => {
      const doc: string = (await inSite(who, `/api/workspaces/${made.body.workspace_id}/docs`, { name: label })).body;
      assert.equal((await inSite(who, `/api/docs/${doc}/access`, { delta: { users: { [sharedWith]: "editors" } } },
        "PATCH")).status, 200);
      return doc;
    },
  };
};

test("a person who leaves the organization can no longer use Grist, and finds everything back at her return", async () => {
  const o = await organizationOfItsOwn("leaving");
  const bobs = await o.docBy(bob, ALICE);
  const alices = await o.docBy(alice, BOB);
  const key = await bob.request(`${GRIST}/api/profile/apikey`,
    { method: "POST", headers: asGrist, body: JSON.stringify({ force: true }) }).then((r) => r.text());
  const reach = async (who: Browser, own: string, shared: string, apiKey?: string) => ({
    own: (await o.inSite(who, `/api/docs/${own}`)).status,
    shared: (await o.inSite(who, `/api/docs/${shared}`)).status,
    sites: (await who.request(`${GRIST}/api/orgs`, { headers: asGrist })).status,
    ...(apiKey && { key: (await fetch(`${GRIST}/api/docs/${own}`, { headers: { authorization: `Bearer ${apiKey}` } })).status }),
  });
  const everything = { own: 200, shared: 200, sites: 200 };
  const nothing = { own: 403, shared: 403, sites: 403 };
  try {
    assert.deepEqual(await reach(bob, bobs, alices, key), { ...everything, key: 200 });
    await o.members({ remove: [BOB], at: at(2) });
    assert.deepEqual(await reach(bob, bobs, alices, key), { ...nothing, key: 403 });
    assert.deepEqual(await o.siteMembers(), [ALICE]);
    // Nothing is taken from him or from the others: his document, the share he made, the share he was given
    assert.ok(await holds("doc_id", bobs, "owners", BOB) && await holds("doc_id", bobs, "editors", ALICE));
    assert.ok(await holds("doc_id", alices, "editors", BOB));
    assert.deepEqual(await reach(alice, alices, bobs), everything);

    await o.members({ add: [BOB], at: at(3) });
    assert.deepEqual(await reach(bob, bobs, alices, key), { ...everything, key: 200 });
    assert.deepEqual(await o.siteMembers(), [ALICE, BOB]);

    // The organization deleted: all its people leave; back with them, each finds what she had
    assert.equal((await admin("DELETE", o.sites)).status, 204);
    assert.deepEqual([await disabled(ALICE), await disabled(BOB)], [true, true]);
    assert.ok(await holds("doc_id", bobs, "owners", BOB) && await holds("doc_id", alices, "owners", ALICE));
    assert.equal((await admin("PUT", o.sites, { name: "leaving" })).status, 200);
    assert.equal((await o.list([ALICE, BOB], 5)).status, 200);
    assert.deepEqual(await reach(bob, bobs, alices), everything);
    assert.deepEqual(await reach(alice, alices, bobs), everything);
  } finally {
    await enableAgain();
  }
});

test("the owner of a drive no longer shared finds its workspace back at her return", async () => {
  const o = await organizationOfItsOwn("revoked");
  assert.equal((await remove(o.name, 2, false, "alice", "revoked")).status, 200);
  try {
    await o.members({ remove: [ALICE], at: at(3) });
    assert.equal((await o.inSite(alice, `/api/workspaces/${o.ws}`)).status, 403);
    await o.members({ add: [ALICE], at: at(4) });
    assert.equal((await o.inSite(alice, `/api/workspaces/${o.ws}`)).body.access, "owners");
  } finally {
    await enableAgain();
  }
});

test("a drive trashed or destroyed while its owner is away gives her nothing at her return", async () => {
  const o = await organizationOfItsOwn("away");
  assert.equal((await remove(o.name, 2, false, "alice", "revoked")).status, 200);
  try {
    await o.members({ remove: [ALICE], at: at(3) });
    assert.deepEqual((await remove(o.name, 4)).body, { state: "removed" });
    await o.members({ add: [ALICE], at: at(5) });
    assert.notEqual((await o.inSite(alice, `/api/workspaces/${o.ws}`)).status, 200);
    assert.ok((await o.inSite(alice, `/api/workspaces/${o.ws}?showRemoved=1`)).body?.removedAt);
    await o.members({ remove: [ALICE], at: at(6) });
    assert.deepEqual((await remove(o.name, 7, true)).body, { state: "destroyed" });
    await o.members({ add: [ALICE], at: at(8) });
    assert.equal((await o.inSite(alice, `/api/workspaces/${o.ws}?showRemoved=1`)).status, 404);
  } finally {
    await enableAgain();
  }
});

test("a list of members that leaves someone out blocks her only until the next list that holds her", async () => {
  const o = await organizationOfItsOwn("nightly");
  const doc = await o.docBy(bob, ALICE);
  const trigger = `refuse_return_${run.replace(/\W/g, "_")}`;
  const newcomer = `new-${run}@grist-drive.test`;
  try {
    // One list takes one person out and brings another in
    assert.equal((await o.list([ALICE, newcomer], 2)).status, 200);
    assert.equal(await disabled(BOB), true);
    assert.deepEqual(await o.siteMembers(), [ALICE, newcomer]);
    assert.equal((await o.list([ALICE, BOB], 3)).status, 200);
    assert.equal(await disabled(BOB), false);
    assert.equal((await o.inSite(bob, `/api/docs/${doc}`)).body.access, "owners");

    // A return cut once he is a member again: the next list still gives him back his account
    assert.equal((await o.list([ALICE], 4)).status, 200);
    await sql(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    const [his] = await sql(`SELECT ${accountOf(BOB)}`);
    await sql(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON users FOR EACH ROW
      WHEN (NEW.id = ${Number(his)} AND OLD.disabled_at IS NOT NULL AND NEW.disabled_at IS NULL)
      EXECUTE FUNCTION ${trigger}()`);
    assert.notEqual((await o.list([ALICE, BOB], 5)).status, 200);
    await sql(`DROP TRIGGER ${trigger} ON users`);
    assert.equal(await disabled(BOB), true);
    assert.equal((await o.list([ALICE, BOB], 6)).status, 200);
    assert.equal(await disabled(BOB), false);
    assert.deepEqual(await o.siteMembers(), [ALICE, BOB]);

    // Cut again, then a list without him: he is out of the site too
    await sql(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON users FOR EACH ROW
      WHEN (NEW.id = ${Number(his)} AND OLD.disabled_at IS NOT NULL AND NEW.disabled_at IS NULL)
      EXECUTE FUNCTION ${trigger}()`);
    assert.equal((await o.list([ALICE], 7)).status, 200);
    assert.notEqual((await o.list([ALICE, BOB], 8)).status, 200);
    await sql(`DROP TRIGGER ${trigger} ON users`);
    assert.deepEqual(await o.siteMembers(), [ALICE, BOB]);
    assert.equal((await o.list([ALICE], 9)).status, 200);
    assert.equal(await disabled(BOB), true);
    assert.deepEqual(await o.siteMembers(), [ALICE]);
  } finally {
    await sql(`DROP TRIGGER IF EXISTS ${trigger} ON users`);
    await sql(`DROP FUNCTION IF EXISTS ${trigger}()`);
    await enableAgain();
  }
});

test("an account an administrator of Grist disabled stays disabled when its person comes back", async () => {
  const o = await organizationOfItsOwn("by-admin");
  try {
    await sql(`UPDATE users SET disabled_at = now(), disabled_reason = NULL WHERE id = ${accountOf(BOB)}`);
    await o.members({ remove: [BOB], at: at(2) });
    await o.members({ add: [BOB], at: at(3) });
    assert.equal(await disabled(BOB), true);
    assert.equal((await o.list([ALICE], 4)).status, 200);
    assert.equal((await o.list([ALICE, BOB], 5)).status, 200);
    assert.equal(await disabled(BOB), true);
    assert.deepEqual(await o.siteMembers(), [ALICE, BOB]);
  } finally {
    await enableAgain();
  }
});

test("a person who left finds the site among hers if a Grist administrator enables her by hand", async () => {
  const o = await organizationOfItsOwn("by-hand");
  await o.docBy(bob, ALICE);
  try {
    await o.members({ remove: [BOB], at: at(2) });
    await enableAgain();
    const orgs = await bob.request(`${GRIST}/api/orgs`, { headers: asGrist }).then((r) => r.json() as Promise<any[]>);
    assert.ok(orgs.some((org) => org.domain === o.site));
  } finally {
    await enableAgain();
  }
});

test("a departure of someone the site never had disables her account all the same, and her return enables it", async () => {
  const sites = `/sites/lone-${run}/`;
  assert.equal((await admin("PUT", sites, { name: "lone" })).status, 201);
  try {
    assert.equal((await admin("POST", `${sites}members/`, { remove: [BOB], at: at(2) })).status, 200);
    assert.equal(await disabled(BOB), true);
    assert.equal((await admin("POST", `${sites}members/`, { add: [BOB], at: at(3) })).status, 200);
    assert.equal(await disabled(BOB), false);
    assert.deepEqual((await admin("GET", sites)).body.members, [BOB]);
  } finally {
    await enableAgain();
  }
});

test("a return dated before the departure changes nothing", async () => {
  const o = await organizationOfItsOwn("late-return");
  try {
    await o.members({ remove: [BOB], at: at(3) });
    await o.members({ add: [BOB], at: at(2) });
    assert.equal((await o.list([ALICE, BOB], 2)).status, 200);
    assert.equal(await disabled(BOB), true);
    assert.deepEqual(await o.siteMembers(), [ALICE]);
  } finally {
    await enableAgain();
  }
});

const withoutSite = (body: object) => admin("POST", `/sites/no-site-${run}/members/`, body);

test("a departure from an organization without a site disables the account all the same", async () => {
  try {
    assert.deepEqual(await withoutSite({ remove: [BOB], at: at(2) }), { status: 404, body: { reason: "no_site" } });
    assert.equal(await disabled(BOB), true);
    assert.equal((await bob.request(`${GRIST}/api/orgs`, { headers: asGrist })).status, 403);
  } finally {
    await enableAgain();
  }
});

test("a return to an organization without a site enables the account again, unless it is older than the departure", async () => {
  try {
    await withoutSite({ remove: [BOB], at: at(3) });
    assert.deepEqual(await withoutSite({ add: [BOB], at: at(2) }), { status: 404, body: { reason: "no_site" } });
    assert.equal(await disabled(BOB), true);
    await withoutSite({ add: [BOB], at: at(4) });
    assert.equal(await disabled(BOB), false);
    assert.equal((await bob.request(`${GRIST}/api/orgs`, { headers: asGrist })).status, 200);
  } finally {
    await enableAgain();
  }
});

test("a deletion of an organization that fails midway leaves its people as they were, and its replay applies it", async () => {
  const o = await organizationOfItsOwn("midway");
  const trigger = `refuse_mark_${run.replace(/\W/g, "_")}`;
  try {
    // The last step, the mark of the deletion on the site, fails
    await sql(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await sql(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON twake_sites FOR EACH ROW
      WHEN (NEW.organization_id = '${o.organization}') EXECUTE FUNCTION ${trigger}()`);
    assert.notEqual((await admin("DELETE", o.sites)).status, 204);
    await sql(`DROP TRIGGER ${trigger} ON twake_sites`);
    assert.deepEqual([await disabled(ALICE), await disabled(BOB)], [false, false]);
    assert.deepEqual(await o.siteMembers(), [ALICE, BOB]);
    assert.equal((await admin("DELETE", o.sites)).status, 204);
    assert.deepEqual([await disabled(ALICE), await disabled(BOB)], [true, true]);
    assert.deepEqual(await o.siteMembers(), []);
  } finally {
    await sql(`DROP TRIGGER IF EXISTS ${trigger} ON twake_sites`);
    await sql(`DROP FUNCTION IF EXISTS ${trigger}()`);
    await enableAgain();
  }
});
