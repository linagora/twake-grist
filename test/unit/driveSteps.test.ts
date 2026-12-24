import assert from "node:assert/strict";
import { test } from "node:test";

import { driveStep } from "../../ext/app/server/lib/twake/driveSteps.ts";

const T1 = new Date("2026-12-24T10:00:00Z");
const T2 = new Date("2026-12-24T11:00:00Z");

test("a drive not known yet gets its workspace", () => {
  assert.deepEqual(driveStep(null, { kind: "ensure", at: T1 }), { state: "live", action: "make" });
});

test("a live drive is renamed by a newer state, not by an older one delivered late", () => {
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "ensure", at: T2 }), { state: "live", action: "rename" });
  assert.deepEqual(driveStep({ state: "live", at: T2 }, { kind: "ensure", at: T1 }), { state: "live", action: null });
});

test("a removed drive goes to the trash once, and a creation delivered after it makes nothing", () => {
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "remove", at: T2 }), { state: "removed", action: "trash" });
  assert.deepEqual(driveStep({ state: "removed", at: T2 }, { kind: "remove", at: T2 }), { state: "removed", action: null });
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "ensure", at: T2 }), { state: "removed", action: null });
});

test("a removal or a destruction of a drive never seen leaves a tombstone, without a workspace to make", () => {
  assert.deepEqual(driveStep(null, { kind: "remove", at: T1 }), { state: "removed", action: null });
  assert.deepEqual(driveStep(null, { kind: "destroy", at: T1 }), { state: "destroyed", action: null });
  assert.deepEqual(driveStep({ state: "destroyed", at: T1 }, { kind: "ensure", at: T2 }), { state: "destroyed", action: null });
});

test("a removed drive whose root comes back from the trash takes its workspace back, not a destroyed one", () => {
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "restore", at: T2 }), { state: "live", action: "restore" });
  // A restoration older than the removal it would undo changes nothing
  assert.deepEqual(driveStep({ state: "removed", at: T2 }, { kind: "restore", at: T1 }), { state: "removed", action: null });
  assert.deepEqual(driveStep({ state: "live", at: T2 }, { kind: "restore", at: T1 }), { state: "live", action: null });
  assert.deepEqual(driveStep({ state: "destroyed", at: T1 }, { kind: "restore", at: T2 }), { state: "destroyed", action: null });
  assert.deepEqual(driveStep(null, { kind: "restore", at: T1 }), { state: "live", action: null });
});

test("removals and restorations follow their dates, even delivered in the other order", () => {
  const [t1, t2, t3, t4] = [1, 2, 3, 4].map((h) => new Date(Date.UTC(2026, 11, 24, h)));
  let known: { state: "live" | "removed" | "destroyed", at: Date } = { state: "live", at: t1 };
  const play = (kind: "remove" | "restore", at: Date) => {
    const step = driveStep(known, { kind, at });
    if (step.action) { known = { state: step.state, at }; }
    return step;
  };
  assert.equal(play("remove", t2).action, "trash");
  assert.equal(play("restore", t3).action, "restore");
  // The next removal (t4) and its restoration (t5) cross: the restoration is kept, the late removal is not
  const t5 = new Date(Date.UTC(2026, 11, 24, 5));
  assert.deepEqual(play("restore", t5), { state: "live", action: "touch" });
  assert.deepEqual(play("remove", t4), { state: "live", action: null });
  assert.equal(known.state, "live");
});

test("a destroyed drive is deleted for good, from the trash or straight, and once", () => {
  assert.deepEqual(driveStep({ state: "removed", at: T1 }, { kind: "destroy", at: T2 }), { state: "destroyed", action: "delete" });
  assert.deepEqual(driveStep({ state: "live", at: T1 }, { kind: "destroy", at: T2 }), { state: "destroyed", action: "delete" });
  assert.deepEqual(driveStep({ state: "destroyed", at: T2 }, { kind: "destroy", at: T2 }), { state: "destroyed", action: null });
  // A removal delivered after the destruction does not bring the workspace back to the trash
  assert.deepEqual(driveStep({ state: "destroyed", at: T2 }, { kind: "remove", at: T1 }), { state: "destroyed", action: null });
});
