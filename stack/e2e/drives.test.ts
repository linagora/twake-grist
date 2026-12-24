/**
 * The stories of the shared drives (C2, S2, S4…), played with Grist on the
 * stack: the drive « Équipe » of acme, alice and frank write in it, gina only
 * reads.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { before, test } from "node:test";

import { ADMIN, Browser, GRIST } from "../../test/stack/helpers.ts";
import { cozy, eventually, INSTANCE, pointers } from "./drive.ts";

const STACK = new URL("..", import.meta.url).pathname;
const alice = new Browser();
const frank = new Browser();
const gina = new Browser();
let driveRoot: string;
let docId: string;

const reads = async (who: Browser) => (await who.request(`${GRIST}/o/docs/api/docs/${docId}`,
  { headers: { origin: GRIST, "x-requested-with": "XMLHttpRequest" } })).status;
const roleOf = async (sub: string) => {
  const info = await (await fetch(`${GRIST}/twake-service/documents/${docId}/`, { headers: ADMIN })).json();
  return info.accessors.find((a: any) => a.sub === sub)?.role;
};

before(async () => {
  await frank.login(`${GRIST}/`, "frank");
  await gina.login(`${GRIST}/`, "gina");
  const drive = cozy("acme", "GET", "/sharings/drives").data.find((d: any) => d.attributes.description === "Équipe");
  driveRoot = drive.attributes.rules[0].values[0];
});

test("C2: alice creates a Grist document in Équipe: the pointer is in the drive, frank edits, gina reads, no personal pointer for them", async () => {
  await alice.login(`${GRIST}/`, "alice");
  const res = await alice.request(`${GRIST}/twake/api/documents`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ instance: INSTANCE("acme"), dir_id: driveRoot }),
  });
  assert.equal(res.status, 200);
  docId = (await res.json()).id;
  const inDrive = await eventually(() => pointers("acme").find((p) => p.externalId === docId));
  assert.equal(inDrive.dirId, driveRoot);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && (await reads(frank)) !== 200) { await new Promise((r) => setTimeout(r, 500)); }
  assert.equal(await reads(frank), 200, "frank reads the document through the drive");
  assert.equal(await reads(gina), 200, "gina reads it");
  assert.equal(await roleOf("frank"), "editor");
  assert.equal(await roleOf("gina"), "reader");
  assert.equal(pointers("frank").find((p) => p.externalId === docId), undefined, "frank has no pointer of his own");
  assert.equal(pointers("gina").find((p) => p.externalId === docId), undefined, "gina has no pointer of her own");
});

test("R1 in a drive: renamed in Grist, the pointer of the drive takes the title", async () => {
  const title = `Drive ${Date.now().toString(36)}`;
  const res = await alice.request(`${GRIST}/o/docs/api/docs/${docId}`, {
    method: "PATCH", headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ name: title }),
  });
  assert.equal(res.status, 200);
  await eventually(() => pointers("acme").find((p) => p.externalId === docId)?.name === `${title}.grist`);
});

test("F4 in a drive: the night pass leaves the pointer of the drive and the accesses of its members", async () => {
  execFileSync("docker", ["compose", "run", "--rm", "-e", "RESYNC_ONCE=true", "side-service"], { cwd: STACK, stdio: "ignore" });
  assert.ok(pointers("acme").find((p) => p.externalId === docId && !p.trashed), "the pointer of the drive stays");
  assert.equal(await reads(frank), 200);
  assert.equal(await roleOf("frank"), "editor");
  assert.equal(pointers("frank").find((p) => p.externalId === docId), undefined);
});
