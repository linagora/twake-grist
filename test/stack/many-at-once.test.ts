import assert from "node:assert/strict";
import { before, test } from "node:test";

import { ADMIN, GRIST, INSTANCE } from "./helpers.ts";

// alice and bob are people of acme (stack/lemonldap/render.py)
const ACME = "acme";
const ALICE = "alice@grist-drive.test";
const BOB = "bob@grist-drive.test";
const run = Date.now().toString(36);
const at = (s: number) => new Date(Date.UTC(2026, 11, 30, 10, 0, s)).toISOString();
// More than the 10 connections of the pool of Grist
const DRIVES = Array.from({ length: 12 }, (_, i) => `at-once-${run}-${i}`);

/** A call of the side service that gives up after 30 s: a Grist that stopped answering fails the test */
const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  return res.status;
};
const members = (sharingId: string, s: number, bob: { read_only?: boolean }) => admin("PUT", "/grants/members/", {
  source_kind: "shared_drive", source_id: sharingId, as_of: at(s), members: [{ email: ALICE }, { email: BOB, ...bob }],
});
const allAtOnce = (call: (sharingId: string) => Promise<number>) => Promise.all(DRIVES.map(call));

before(async () => {
  assert.ok([200, 201].includes(await admin("PUT", `/sites/${ACME}/`, { name: "Acme" })));
  await admin("POST", `/sites/${ACME}/members/`, { add: [ALICE, BOB], at: new Date().toISOString() });
  for (const sharingId of DRIVES) { assert.equal(await members(sharingId, 1, {}), 200); }
});

test("twelve drives made, changed and revoked at once all get an answer", async () => {
  assert.deepEqual(await allAtOnce((sharingId) => admin("PUT", `/drives/${sharingId}/`, {
    instance: `https://${INSTANCE("alice")}/`, organization_id: ACME, owner_email: ALICE, name: sharingId,
    root_id: `${sharingId}-root`, at: at(2),
  })), DRIVES.map(() => 201));
  assert.deepEqual(await allAtOnce((sharingId) => members(sharingId, 3, { read_only: true })), DRIVES.map(() => 200));
  assert.deepEqual(await allAtOnce((sharingId) => admin("POST", `/drives/${sharingId}/remove`, {
    instance: `https://${INSTANCE("alice")}/`, at: at(4), permanent: false, reason: "revoked",
  })), DRIVES.map(() => 200));
  assert.equal(await admin("GET", `/drives/${DRIVES[0]}/`), 200);
});
