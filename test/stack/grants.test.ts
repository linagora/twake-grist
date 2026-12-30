import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

const DRIVE = `drive-${Date.now().toString(36)}`;
const ACME = INSTANCE("acme");
const alice = new Browser();
const frank = new Browser();
const gina = new Browser();
let events: Awaited<ReturnType<typeof listen>>;
let docId: string;
let grantId: string;

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const reads = async (who: Browser) => (await who.request(`${GRIST}/o/docs/api/docs/${docId}`,
  { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } })).status;
const entry = async (sub: string) => (await admin("POST", "/entry-points/", { people: [sub], within: docId }))
  .body.results[sub].entry_points[0];
const members = (...m: [string, boolean][]) => m.map(([uid, ro]) => ({ email: `${uid}@grist-drive.test`, sub: uid, read_only: ro }));

before(async () => {
  events = await listen("grants");
  await frank.login(`${GRIST}/`, "frank");
  await gina.login(`${GRIST}/`, "gina");
  docId = (await createFromDrive(alice, "alice", "grants")).body!.id;
});
after(() => events.close());

test("C2/S1: a pointer created in a shared drive poses the grant of the drive, once", async () => {
  const proof = (await events.events((e) => e.data?.id === docId && e.data?.placement)).find((e) => e.data?.placement)
    .data.placement.proof;
  const posed = await admin("POST", `/documents/${docId}/grants/`, {
    creation_proof: proof, source_kind: "shared_drive", source_id: DRIVE, name: "Équipe", owner_instance: ACME,
    role: "editor", as_of: new Date().toISOString(),
  });
  assert.equal(posed.status, 201);
  grantId = posed.body.id;
  assert.equal(posed.body.source_id, DRIVE);
  const created = (await events.events((e) => e.type.endsWith("grant.created.v1") && e.data.grant_id === grantId))
    .find((e) => e.type.endsWith("grant.created.v1") && e.data.grant_id === grantId);
  assert.equal(created?.data.document_id, docId);
  assert.deepEqual((await admin("GET", `/grants/?source_kind=shared_drive&source_id=${DRIVE}`)).body.results.map((g: any) => g.id), [grantId]);
});

test("S4/S6: the members of the drive get the document, a read-only member as a viewer, through the drive", async () => {
  assert.equal(await reads(frank), 403);
  const put = await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: DRIVE, members: members(["frank", false], ["gina", true]), as_of: "2026-12-10T12:00:00Z",
  });
  assert.equal(put.status, 200);
  const report = put.body.documents[0];
  assert.equal(report.document_id, docId);
  assert.deepEqual(report.changed.map((p: any) => `${p.sub}:${p.role}`).sort(), ["frank:editor", "gina:reader"]);
  assert.equal(await reads(frank), 200);
  assert.equal(await reads(gina), 200);
  assert.deepEqual(await entry("frank"), { id: docId, title: "Untitled document", role: "editor", deleted: false, in_drive: true });
  const info = (await admin("GET", `/documents/${docId}/`)).body;
  assert.ok(info.accessors.some((a: any) => a.sub === "frank" && a.role === "editor" && a.managed));
  assert.deepEqual(info.grants.map((g: any) => g.id), [grantId]);
  // S8: the share dialog shows them apart, to anyone who has the document, frank included
  const dialog = await (await frank.request(`${GRIST}/twake/api/documents/${docId}/accesses`)).json();
  assert.deepEqual(dialog.twake_grants.map((g: any) => g.members.map((m: any) => `${m.email}:${m.role}`)),
    [["frank@grist-drive.test:editors", "gina@grist-drive.test:viewers"]]);
});

test("an older list changes nothing; on the route of the grant it is refused", async () => {
  const older = await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: DRIVE, members: [], as_of: "2026-12-10T11:00:00Z",
  });
  assert.deepEqual(older.body, { documents: [] });
  assert.equal(await reads(frank), 200);
  const refused = await admin("PUT", `/grants/${grantId}/members/`, { members: [], as_of: "2026-12-10T11:00:00Z" });
  assert.equal(refused.status, 409);
});

test("a full list is reported on the documents whose members it changes, and again when delivered again", async () => {
  const drive = `${DRIVE}-reports`;
  const source = { source_kind: "shared_drive", source_id: drive };
  const join = async (name: string) => {
    const key = `${INSTANCE("alice")}:${drive}-${name}`;
    const id = (await admin("POST", `/documents/${docId}/copies/`, { key, owner_instance: INSTANCE("alice") })).body.id;
    assert.equal((await admin("POST", `/documents/${id}/grants/`, {
      ...source, copy_key: key, name: "Reports", owner_instance: ACME, role: "editor", as_of: new Date().toISOString(),
    })).status, 201);
    return id as string;
  };
  const reports = async (as_of: string, ...list: [string, boolean][]) =>
    (await admin("PUT", "/grants/members/", { ...source, members: members(...list), as_of })).body.documents;
  const ids = (documents: any[]) => documents.map((d) => d.document_id).sort();
  const both: [string, boolean][] = [["frank", false], ["gina", true]];

  const first = await join("first");
  assert.deepEqual(ids(await reports("2026-12-10T12:00:00Z", ...both)), [first]);
  assert.deepEqual(await reports("2026-12-10T12:01:00Z", ...both), []);

  // A document that joins the drive since is reported alone
  const second = await join("second");
  assert.deepEqual(ids(await reports("2026-12-10T12:02:00Z", ...both)), [second]);
  assert.deepEqual(ids(await reports("2026-12-10T12:02:00Z", ...both)), [second]);

  // A list delivered again names the members it removed again
  for (let i = 0; i < 2; i++) {
    const documents = await reports("2026-12-10T12:03:00Z", ["frank", false]);
    assert.deepEqual(ids(documents), [first, second].sort());
    assert.deepEqual(documents.map((d: any) => d.removed.map((p: any) => p.sub)), [["gina"], ["gina"]]);
  }

  // What a member event reported is not reported again by the list that follows
  const added = await admin("POST", "/grants/members/", {
    ...source, add: members(["gina", true]), remove: [], at: "2026-12-10T12:04:00Z",
  });
  assert.equal(added.body.documents.length, 2);
  assert.deepEqual(await reports("2026-12-10T12:05:00Z", ...both), []);

  // Members known by their instance alone are told apart by it
  const byInstance = async (as_of: string, uid: string) => ids((await admin("PUT", "/grants/members/",
    { ...source, members: [{ workplace_fqdn: INSTANCE(uid) }], as_of })).body.documents);
  assert.deepEqual(await byInstance("2026-12-10T12:06:00Z", "frank"), [first, second].sort());
  assert.deepEqual(await byInstance("2026-12-10T12:07:00Z", "gina"), [first, second].sort());
});

test("a source is a shared drive or a group with an id, a grant is named by its id", async () => {
  for (const source of [{}, { source_kind: "team", source_id: DRIVE }, { source_kind: "shared_drive", source_id: " " }]) {
    assert.equal((await admin("POST", "/grants/members/", { ...source, add: [], remove: [] })).status, 400, JSON.stringify(source));
  }
  assert.equal((await admin("GET", `/grants/${grantId}/`)).body.id, grantId);
  assert.equal((await admin("GET", "/grants/not-a-uuid/")).status, 404);
});

test("the shares the owner changes in Grist, and the inheritance she limits, leave the members of the drive alone", async () => {
  const patch = async (delta: unknown) => (await alice.request(`${GRIST}/o/docs/api/docs/${docId}/access`, {
    method: "PATCH", headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ delta }),
  })).status;
  assert.equal(await patch({ users: { "erin@grist-drive.test": "viewers" } }), 200);
  assert.equal(await reads(frank), 200);
  assert.equal(await reads(gina), 200);
  // Grist drops the teams with the inheritance, or when the document moves; its audit logger, called right after,
  // ties them back
  const readsSoon = async (who: Browser) => {
    let status = 0;
    for (let i = 0; i < 20 && status !== 200; i++) {
      status = await reads(who);
      if (status !== 200) { await new Promise((r) => setTimeout(r, 250)); }
    }
    return status;
  };
  assert.equal(await patch({ maxInheritedRole: "viewers" }), 200);
  assert.equal(await readsSoon(frank), 200);
  assert.equal(await patch({ maxInheritedRole: "owners", users: { "erin@grist-drive.test": null } }), 200);
  assert.equal(await readsSoon(gina), 200);
  const h = { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" };
  const ws = await (await alice.request(`${GRIST}/o/docs/api/orgs/current/workspaces`,
    { method: "POST", headers: h, body: JSON.stringify({ name: `Moved ${Date.now()}` }) })).json();
  assert.equal((await alice.request(`${GRIST}/o/docs/api/docs/${docId}/move`,
    { method: "PATCH", headers: h, body: JSON.stringify({ workspace: ws }) })).status, 200);
  assert.equal(await readsSoon(frank), 200);
  assert.equal(await readsSoon(gina), 200);
});

test("S5: a member leaves the drive and loses the document; a removal older than her row changes nothing", async () => {
  const stale = await admin("POST", "/grants/members/", {
    source_kind: "shared_drive", source_id: DRIVE, add: [], remove: members(["frank", false]), at: "2026-12-10T11:30:00Z",
  });
  assert.equal(stale.status, 200);
  assert.equal(await reads(frank), 200);
  const removed = await admin("POST", "/grants/members/", {
    source_kind: "shared_drive", source_id: DRIVE, add: [], remove: members(["frank", false]), at: "2026-12-10T13:00:00Z",
  });
  assert.deepEqual(removed.body.documents[0].removed.map((p: any) => p.sub), ["frank"]);
  assert.equal(await reads(frank), 403);
  assert.equal(await entry("frank"), undefined);
});

const change = async (add: unknown[], remove: unknown[], at: string) => assert.equal((await admin("POST",
  "/grants/members/", { source_kind: "shared_drive", source_id: DRIVE, add, remove, at })).status, 200);

test("two e-mails of an instance told one by one: the removal of either keeps the person in the drive", async () => {
  // Stack tells `member.added` for each e-mail, then the removal of the revoked one alone
  const entries = [{ workplace_fqdn: INSTANCE("frank") },
    { email: "frank.other@grist-drive.test", workplace_fqdn: INSTANCE("frank") }];
  let hour = 14;
  for (const revoked of entries) {
    await change([entries[0]], [], `2026-12-10T${hour++}:00:00Z`);
    await change([entries[1]], [], `2026-12-10T${hour++}:00:00Z`);
    await change([], [revoked], `2026-12-10T${hour++}:00:00Z`);
    assert.equal(await reads(frank), 200, JSON.stringify(revoked));
    await change([], entries, `2026-12-10T${hour++}:00:00Z`);
    assert.equal(await reads(frank), 403);
  }
});

test("known limit: a removal received before its addition takes the row of the instance", async () => {
  // The addition of the second e-mail is received after its removal: the access comes back with the next full list
  const known = { email: "frank@grist-drive.test", workplace_fqdn: INSTANCE("frank") };
  const late = { email: "frank.late@grist-drive.test", workplace_fqdn: INSTANCE("frank") };
  await change([known], [], "2026-12-11T10:00:00Z");
  await change([], [late], "2026-12-11T12:00:00Z");
  await change([late], [], "2026-12-11T11:00:00Z");
  assert.equal(await reads(frank), 403);
  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: DRIVE, members: [...members(["gina", true]), known],
    as_of: "2026-12-11T13:00:00Z",
  })).status, 200);
  assert.equal(await reads(frank), 200);
  await change([], [known], "2026-12-11T14:00:00Z");
});

test("a member invited back under another name is removed", async (t) => {
  const id = (await createFromDrive(alice, "alice", "grants-back")).body!.id;
  const placed = (e: any) => e.data?.id === id && e.data?.placement;
  const proof = (await events.events(placed)).find(placed).data.placement.proof;
  const source = { source_kind: "shared_drive", source_id: `${DRIVE}-back` };
  assert.equal((await admin("POST", `/documents/${id}/grants/`, {
    ...source, creation_proof: proof, name: "Équipe", owner_instance: ACME, role: "editor",
    as_of: new Date().toISOString(),
  })).status, 201);
  const cases: [string, boolean[], (host: string) => string][] = [
    ["by-address", [], (host) => host],
    ["right-changed-before", [true], (host) => host],
    ["address-with-a-slash", [true], (host) => `https://${host}/`],
  ];
  for (const [name, rightsBefore, address] of cases) {
    await t.test(name, async () => {
      const uid = `${name}-${DRIVE}`;
      const bob = { sub: uid, email: `${uid}@grist-drive.test`, workplace_fqdn: INSTANCE(uid) };
      assert.ok((await admin("POST", "/users/", bob)).status < 300);
      const again = { workplace_fqdn: address(INSTANCE(uid)) };
      let second = 0;
      const tell = async (add: unknown[], remove: unknown[]) => assert.equal((await admin("POST", "/grants/members/",
        { ...source, add, remove, at: `2026-12-12T10:00:0${second++}Z` })).status, 200);
      const role = async () => (await admin("GET", `/documents/${id}/`)).body.accessors
        .find((a: any) => a.sub === uid)?.role;

      await tell([bob], []);
      for (const read_only of rightsBefore) { await tell([{ ...bob, read_only }], []); }
      await tell([], [bob]);
      await tell([again], []);
      assert.equal(await role(), "editor");
      await tell([{ ...again, read_only: true }], []);
      assert.equal(await role(), "reader");
      await tell([], [again]);
      assert.equal(await role(), undefined);
    });
  }
});

test("S3: the grant taken back, the members lose the document; the event names them", async () => {
  assert.equal((await admin("DELETE", `/documents/${docId}/grants/${grantId}/`)).status, 204);
  assert.equal(await reads(gina), 403);
  const deleted = (await events.events((e) => e.type.endsWith("grant.deleted.v1") && e.data.grant_id === grantId))
    .find((e) => e.type.endsWith("grant.deleted.v1") && e.data.grant_id === grantId);
  assert.deepEqual(deleted?.data.members.map((p: any) => p.sub), ["gina"]);
  assert.deepEqual((await admin("GET", `/grants/?source_kind=shared_drive&source_id=${DRIVE}`)).body.results, []);
});

test("a document still in a drive is deleted for good by its owner", async () => {
  const other = (await createFromDrive(alice, "alice", "grants-delete")).body!.id;
  const proof = (await events.events((e) => e.data?.id === other && e.data?.placement)).find((e) => e.data?.placement)
    .data.placement.proof;
  const drive = `${DRIVE}-delete`;
  assert.equal((await admin("POST", `/documents/${other}/grants/`, {
    creation_proof: proof, source_kind: "shared_drive", source_id: drive, name: "Équipe", owner_instance: ACME,
    role: "editor", as_of: new Date().toISOString(),
  })).status, 201);
  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: drive, members: members(["frank", false]), as_of: new Date().toISOString(),
  })).status, 200);
  const del = await alice.request(`${GRIST}/o/docs/api/docs/${other}`,
    { method: "DELETE", headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } });
  assert.equal(del.status, 200);
  assert.equal((await admin("GET", `/documents/${other}/`)).status, 404);
  // The drive no longer names it, and its members still change
  let left: unknown[] = [{}];
  for (let i = 0; i < 20 && left.length; i++) {
    left = (await admin("GET", `/grants/?source_kind=shared_drive&source_id=${drive}`)).body.results;
    if (left.length) { await new Promise((r) => setTimeout(r, 250)); }
  }
  assert.deepEqual(left, []);
  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: drive, members: [], as_of: new Date().toISOString(),
  })).status, 200);
});

test("the members of a drive change while an account holds options Postgres reads no field of", async (t) => {
  assert.ok([200, 201].includes((await admin("POST", "/users/", { email: "nils@example.net", sub: "sub-nils" })).status));
  // Grist refuses such options through its routes: they are written in the database, as an older account may hold them
  const psql = (process.env.GRIST_PSQL ??
    "docker compose -f stack/compose.yml exec -T grist-postgres psql -U grist -d grist").split(" ");
  const options = (value: string) => execFileSync(psql[0], [...psql.slice(1), "-qAt", "-v", "ON_ERROR_STOP=1", "-c",
    `UPDATE users SET options = '${value}' WHERE id = (SELECT user_id FROM logins WHERE email = 'nils@example.net')`]);
  options('{"ssoExtraInfo":{"sub":"sub-nils","organizationId":"acme\\u0000"}}');
  t.after(() => options('{"ssoExtraInfo":{"sub":"sub-nils"}}'));
  const other = (await createFromDrive(alice, "alice", "grants-options")).body!.id;
  const proof = (await events.events((e) => e.data?.id === other && e.data?.placement)).find((e) => e.data?.placement)
    .data.placement.proof;
  const drive = `${DRIVE}-options`;
  assert.equal((await admin("POST", `/documents/${other}/grants/`, {
    creation_proof: proof, source_kind: "shared_drive", source_id: drive, name: "Équipe", owner_instance: ACME,
    role: "editor", as_of: new Date().toISOString(),
  })).status, 201);
  const list = (uids: string[]) => admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: drive, as_of: new Date().toISOString(),
    members: uids.map((uid) => ({ email: `${uid}@grist-drive.test`, sub: uid, workplace_fqdn: INSTANCE(uid) })),
  });
  const frankReads = async () => (await frank.request(`${GRIST}/o/docs/api/docs/${other}`,
    { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } })).status;
  assert.equal((await list(["frank"])).status, 200);
  assert.equal(await frankReads(), 200);
  assert.equal((await list([])).status, 200);
  assert.equal(await frankReads(), 403);
});
