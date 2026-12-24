/**
 * The moves between drives (S1, S3, S11, S12), made as Drive makes them: the
 * stack moves the pointer, publishes the move, and the side service tells
 * Grist. « Équipe »: alice and frank write, gina reads; « Projet »: alice and
 * erin write.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST } from "../../test/stack/helpers.ts";
import { cozy, eventually, INSTANCE, pointerOf, pointers } from "./drive.ts";

const STACK = new URL("..", import.meta.url).pathname;
const ACME = `http://${INSTANCE("acme")}`;
const ROOT = "io.cozy.files.root-dir";
const alice = new Browser();
const frank = new Browser();
const gina = new Browser();
const erin = new Browser();
const drives: Record<string, { id: string, root: string }> = {};
let docId: string;

const move = (uid: string, source: unknown, dest: unknown) => execFileSync(`${STACK}scripts/drive-move.sh`,
  [uid, JSON.stringify(source), JSON.stringify(dest)], { cwd: STACK, encoding: "utf8" });
const inDrive = (name: string, fileId: string) => ({ instance: ACME, sharing_id: drives[name].id, file_id: fileId });
const toDrive = (name: string) => ({ instance: ACME, sharing_id: drives[name].id, dir_id: drives[name].root });
const reads = async (who: Browser) => (await who.request(`${GRIST}/o/docs/api/docs/${docId}`,
  { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } })).status;
/** The status a person ends up with, once the change has gone through the queue */
const readsSoon = async (who: Browser, expected: number, ms = 20000) => {
  const end = Date.now() + ms;
  let status = await reads(who);
  while (status !== expected && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 500));
    status = await reads(who);
  }
  return status;
};
const info = async () => (await fetch(`${GRIST}/twake-service/documents/${docId}/`, { headers: ADMIN })).json();
const roleOf = async (sub: string) => (await info()).accessors.find((a: any) => a.sub === sub)?.role;
const inAcme = () => pointers("acme").find((p) => p.externalId === docId && !p.trashed);

before(async () => {
  for (const [who, uid] of [[frank, "frank"], [gina, "gina"], [erin, "erin"]] as const) { await who.login(`${GRIST}/`, uid); }
  for (const d of cozy("acme", "GET", "/sharings/drives").data) {
    drives[d.attributes.description] = { id: d.id, root: d.attributes.rules[0].values[0] };
  }
  assert.ok(drives["Équipe"] && drives["Projet"], "setup.sh makes both drives");
  docId = (await createFromDrive(alice, "alice", ROOT)).body!.id;
  await eventually(() => pointerOf("alice", docId));
});

test("S1: alice moves her document into Équipe: its members get it, the pointer is in the drive, not in her Drive", async () => {
  assert.equal(move("alice", { file_id: pointerOf("alice", docId)!.id }, toDrive("Équipe")), "201");
  const there = await eventually(inAcme, 20000);
  assert.equal(there.dirId, drives["Équipe"].root);
  assert.equal(await readsSoon(frank, 200), 200);
  assert.equal(await readsSoon(gina, 200), 200);
  assert.equal(await roleOf("frank"), "editor");
  assert.equal(await roleOf("gina"), "reader");
  await eventually(() => pointerOf("alice", docId) === undefined || pointerOf("alice", docId)!.trashed);
  assert.equal(await reads(alice), 200, "alice owns it still");
});

test("S12: from Équipe to Projet: the members of Équipe lose it, those of Projet get it", async () => {
  assert.equal(move("alice", inDrive("Équipe", inAcme()!.id), toDrive("Projet")), "201");
  await eventually(() => inAcme()?.dirId === drives["Projet"].root, 20000);
  assert.equal(await readsSoon(erin, 200), 200);
  assert.equal(await roleOf("erin"), "editor");
  assert.equal(await readsSoon(frank, 403), 403);
  assert.equal(await readsSoon(gina, 403), 403);
  assert.deepEqual((await info()).grants.map((g: any) => g.name), ["Projet"]);
});

test("S14: erin, an editor through Projet, takes it out: refused, the pointer goes back to Projet", async () => {
  const before = inAcme()!;
  assert.equal(move("erin", inDrive("Projet", before.id), { dir_id: ROOT }), "201");
  await eventually(() => inAcme()?.dirId === drives["Projet"].root && !pointerOf("erin", docId), 30000);
  assert.equal(await readsSoon(erin, 200), 200);
  assert.equal(await roleOf("erin"), "editor");
  assert.deepEqual((await info()).grants.map((g: any) => g.name), ["Projet"]);
});

test("S11: frank, a direct editor and a writer of Équipe, moves his pointer into Équipe: refused, it goes back", async () => {
  const other = (await createFromDrive(alice, "alice", ROOT)).body!.id;
  const shared = await alice.request(`${GRIST}/o/docs/api/docs/${other}/access`, {
    method: "PATCH", headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ delta: { users: { "frank@grist-drive.test": "editors" } } }),
  });
  assert.equal(shared.status, 200);
  const his = await eventually(() => pointerOf("frank", other), 20000);
  assert.equal(move("frank", { file_id: his.id }, toDrive("Équipe")), "201");
  // The stack has moved it; the side service sees the refusal of Grist and puts it back
  await new Promise((r) => setTimeout(r, 5000));
  const back = await eventually(() => { const p = pointerOf("frank", other); return p && !p.trashed && p.dirId === his.dirId && p; }, 30000);
  assert.equal(back.dirId, his.dirId);
  assert.equal(pointers("acme").find((p) => p.externalId === other && !p.trashed), undefined);
  const status = async () => (await gina.request(`${GRIST}/o/docs/api/docs/${other}`,
    { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } })).status;
  assert.equal(await status(), 403);
});

test("S3: alice takes it back to her Drive: the members of Projet lose it, her pointer is back", async () => {
  assert.equal(move("alice", inDrive("Projet", inAcme()!.id), { dir_id: ROOT }), "201");
  await eventually(() => pointerOf("alice", docId) && !pointerOf("alice", docId)!.trashed, 20000);
  assert.equal(await readsSoon(erin, 403), 403);
  // One pointer: where she put it, or in her folder Grist when the side service gave her one before the stack
  // brought the moved file over (the same race as Docs, the duplicate is removed)
  await new Promise((r) => setTimeout(r, 3000));
  const mine = pointers("alice").filter((p) => p.externalId === docId && !p.trashed);
  assert.equal(mine.length, 1);
  const folder = cozy("alice", "GET", `/files/${mine[0].dirId}`).data.attributes;
  assert.ok(mine[0].dirId === ROOT || folder.path === "/Grist", `in ${folder.path}`);
  assert.deepEqual((await info()).grants, []);
  assert.equal(inAcme(), undefined);
});

// Needs a cozy-stack that dates a pointer by its move
test("S3 race: a command computed before alice took the document out of a drive does not remove the pointer she moved", async () => {
  const other = (await createFromDrive(alice, "alice", ROOT)).body!.id;
  const first = await eventually(() => pointerOf("alice", other), 20000);
  assert.equal(move("alice", { file_id: first.id }, toDrive("Projet")), "201");
  const inProjet = await eventually(() => pointers("acme").find((p) => p.externalId === other && !p.trashed), 20000);
  await new Promise((r) => setTimeout(r, 3000));
  // What a slow pass over the drive computes while the document is still in it: alice keeps no pointer of her own
  const before = new Date().toISOString();
  assert.equal(move("alice", inDrive("Projet", inProjet.id), { dir_id: ROOT }), "201");
  // The pass delivers its command right after the move, before the side service has taken the move in
  execFileSync(`${STACK}scripts/rabbit-publish.sh`, ["drive", "drive.pointer.batch", JSON.stringify({
    app: "grist-side-service", mime: "application/vnd.twake.grist", folder: "Grist",
    items: [{ op: "remove", instance: INSTANCE("alice"), externalId: other, asOf: before }],
  })], { cwd: STACK, encoding: "utf8" });
  await new Promise((r) => setTimeout(r, 5000));
  const mine = pointers("alice").filter((p) => p.externalId === other && !p.trashed);
  assert.deepEqual(mine.map((p) => p.dirId), [ROOT]);
});
