import assert from "node:assert/strict";
import { test } from "node:test";

import { accessRemoval, driveStep, type DriveState } from "../../ext/app/server/lib/twake/driveSteps.ts";

test("those who leave lose their own access to a document, never the owner of the drive nor the kept accounts", () => {
  const users = [
    { id: 1, email: "install@example.net", access: "owners" },
    { id: 2, email: "Alice@example.net", access: "owners" },
    { id: 3, email: "bob@example.net", access: "owners" },
    { id: 4, email: "carol@example.net", access: "viewers" },
    { id: 5, email: "erin@example.net", access: null },
  ];
  const keep = { ids: [1], email: "alice@example.net" };
  assert.deepEqual(accessRemoval(users, keep, null), { "bob@example.net": null, "carol@example.net": null });
  assert.deepEqual(accessRemoval(users, keep, ["carol@example.net", "alice@example.net"]), { "carol@example.net": null });
  assert.equal(accessRemoval(users, keep, ["erin@example.net"]), null);
});

const T1 = new Date("2026-12-24T10:00:00Z");
const T2 = new Date("2026-12-24T11:00:00Z");

test("a drive not known yet gets its workspace", () => {
  assert.deepEqual(driveStep(null, { kind: "ensure", at: T1 }), { state: "live", action: "make" });
});

test("a live drive is renamed by a newer state or rename, not by an older one delivered late", () => {
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "ensure", at: T2 }), { state: "live", action: "rename" });
  assert.deepEqual(driveStep({ state: "live", at: T2 }, { kind: "ensure", at: T1 }), { state: "live", action: null });
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "rename", at: T2 }), { state: "live", action: "rename" });
  assert.deepEqual(driveStep({ state: "live", at: T2 }, { kind: "rename", at: T1 }), { state: "live", action: null });
});

test("a rename makes no workspace, and leaves a drive no longer shared as it is", () => {
  assert.deepEqual(driveStep(null, { kind: "rename", at: T1 }), { state: "live", action: null });
  assert.deepEqual(driveStep({ state: "revoked", at: T1 }, { kind: "rename", at: T2 }), { state: "revoked", action: null });
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "rename", at: T2 }), { state: "removed", action: null });
});

test("a drive its owner stops sharing stays hers, once, and a creation delivered after it makes nothing", () => {
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "revoke", at: T2 }), { state: "revoked", action: "keep" });
  assert.deepEqual(driveStep({ state: "revoked", at: T2 }, { kind: "revoke", at: T2 }), { state: "revoked", action: null });
  assert.deepEqual(driveStep({ state: "revoked", at: T1 }, { kind: "ensure", at: T2 }), { state: "revoked", action: null });
  assert.deepEqual(driveStep({ state: "live", at: T2 }, { kind: "revoke", at: T1 }), { state: "live", action: null });
});

test("a drive whose root goes to the trash, live or no longer shared, puts its workspace in the trash once", () => {
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "remove", at: T2 }), { state: "removed", action: "trash" });
  assert.deepEqual(driveStep({ state: "revoked", at: T1 }, { kind: "remove", at: T2 }), { state: "removed", action: "trash" });
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "remove", at: T2 }), { state: "removed", action: null });
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "ensure", at: T2 }), { state: "removed", action: null });
  // A revocation delivered after the trash does not take the workspace out of it
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "revoke", at: T2 }), { state: "removed", action: null });
});

test("a removal or a destruction of a drive never seen leaves a tombstone, without a workspace to make", () => {
  assert.deepEqual(driveStep(null, { kind: "remove", at: T1 }), { state: "removed", action: null });
  assert.deepEqual(driveStep(null, { kind: "revoke", at: T1 }), { state: "revoked", action: null });
  assert.deepEqual(driveStep(null, { kind: "destroy", at: T1 }), { state: "destroyed", action: null });
  assert.deepEqual(driveStep({ state: "destroyed", at: T1 }, { kind: "ensure", at: T2 }), { state: "destroyed", action: null });
});

test("only a root back from the trash takes its workspace back, for its owner, and not a destroyed one", () => {
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "restore", at: T2 }), { state: "revoked", action: "restore" });
  // A restoration older than the removal it would undo changes nothing
  assert.deepEqual(driveStep({ state: "removed", at: T2 }, { kind: "restore", at: T1 }), { state: "removed", action: null });
  assert.deepEqual(driveStep({ state: "live", at: T2 }, { kind: "restore", at: T1 }), { state: "live", action: null });
  assert.deepEqual(driveStep({ state: "revoked", at: T2 }, { kind: "restore", at: T1 }), { state: "revoked", action: null });
  assert.deepEqual(driveStep({ state: "destroyed", at: T1 }, { kind: "restore", at: T2 }), { state: "destroyed", action: null });
  assert.deepEqual(driveStep(null, { kind: "restore", at: T1 }), { state: "live", action: null });
});

test("a newer return of the root revokes a drive still live, and the older removal then changes nothing", () => {
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "restore", at: T2 }), { state: "revoked", action: "keep" });
  assert.deepEqual(driveStep({ state: "revoked", at: T2 }, { kind: "remove", at: T1 }), { state: "revoked", action: null });
});

test("removals and restorations follow their dates, even delivered in the other order", () => {
  const [t1, t2, t3, t4, t5, t6] = [1, 2, 3, 4, 5, 6].map((h) => new Date(Date.UTC(2026, 11, 24, h)));
  let known: { state: DriveState, at: Date } = { state: "live", at: t1 };
  const play = (kind: "revoke" | "remove" | "restore", at: Date) => {
    const step = driveStep(known, { kind, at });
    if (step.action) { known = { state: step.state, at }; }
    return step;
  };
  assert.equal(play("revoke", t2).action, "keep");
  assert.equal(play("remove", t3).action, "trash");
  assert.equal(play("restore", t4).action, "restore");
  // The next removal (t5) and its restoration (t6) cross: the restoration is kept, the late removal is not
  assert.deepEqual(play("restore", t6), { state: "revoked", action: "touch" });
  assert.deepEqual(play("remove", t5), { state: "revoked", action: null });
  assert.equal(known.state, "revoked");
});

test("a destroyed drive is deleted for good, from any state, and once", () => {
  for (const state of ["live", "revoked", "removed"] as const) {
    assert.deepEqual(driveStep({ state, at: T1 }, { kind: "destroy", at: T2 }), { state: "destroyed", action: "delete" });
  }
  assert.deepEqual(driveStep({ state: "destroyed", at: T2 }, { kind: "destroy", at: T2 }), { state: "destroyed", action: null });
  // A removal delivered after the destruction does not bring the workspace back to the trash
  assert.deepEqual(driveStep({ state: "destroyed", at: T2 }, { kind: "remove", at: T1 }), { state: "destroyed", action: null });
});
