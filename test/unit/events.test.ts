import assert from "node:assert/strict";
import { test } from "node:test";

import {
  accessChangesOfAudit, bareInstance, changedAccessOf, documentEventOfAudit, EVENT_TYPES, makeEvent, parsePlacement,
} from "../../ext/app/server/lib/twake/events.ts";

test("a rename gives document.updated, with the document as Docs names it", () => {
  assert.deepEqual(documentEventOfAudit("document.rename", {
    previous: { document: { id: "doc1", name: "A" } },
    current: { document: { id: "doc1", name: "B" } },
  }), { type: EVENT_TYPES.documentUpdated, data: { id: "doc1", title: "B" } });
});

test("a duplicate gives document.created for the copy", () => {
  assert.deepEqual(documentEventOfAudit("document.duplicate", {
    original: { document: { id: "src", name: "S" } },
    duplicate: { document: { id: "copy", name: "S (copy)" } },
    options: { as_template: false },
  }), { type: EVENT_TYPES.documentCreated, data: { id: "copy", title: "S (copy)" } });
});

test("trash, restore and delete are passed on", () => {
  const details = { document: { id: "d" } };
  assert.equal(documentEventOfAudit("document.move_to_trash", details)?.type, EVENT_TYPES.documentTrashed);
  assert.equal(documentEventOfAudit("document.restore_from_trash", details)?.type, EVENT_TYPES.documentRestored);
  assert.equal(documentEventOfAudit("document.delete", details)?.type, EVENT_TYPES.documentDeleted);
});

test("actions Drive does not show give nothing", () => {
  assert.equal(documentEventOfAudit("document.open", { document: { id: "d" } }), null);
  assert.equal(documentEventOfAudit("document.change_access", { document: { id: "d" } }), null);
  assert.equal(documentEventOfAudit("document.rename", {}), null);
});

test("an access change gives one change per person, null when taken back", () => {
  assert.deepEqual(accessChangesOfAudit("document.change_access", {
    document: { id: "d" },
    access_changes: { users: [{ id: 7, email: "bob@x", access: "editors" }, { id: 8, access: null }], public_access: null },
  }), [{ documentId: "d", userId: 7, access: "editors" }, { documentId: "d", userId: 8, access: null }]);
  assert.deepEqual(accessChangesOfAudit("document.change_access", { document: { id: "d" }, access_changes: { public_access: "viewers" } }), []);
  assert.deepEqual(accessChangesOfAudit("document.rename", {}), []);
});

test("any access change, the inheritance included, names the document whose grants are tied back", () => {
  assert.equal(changedAccessOf("document.change_access", { document: { id: "d" }, access_changes: { max_inherited_access: "viewers" } }), "d");
  assert.equal(changedAccessOf("document.move", { current: { document: { id: "d" } } }), "d");
  assert.equal(changedAccessOf("document.rename", { document: { id: "d" } }), null);
});

test("an instance is named by its host, whether the stack gives it as a URL or not", () => {
  assert.equal(bareInstance("http://Alice.g.example:4680"), "alice.g.example:4680");
  assert.equal(bareInstance("https://alice.g.example/"), "alice.g.example");
  assert.equal(bareInstance("alice.g.example:4680"), "alice.g.example:4680");
});

test("an event names its actor by sub", () => {
  const event = makeEvent(EVENT_TYPES.accessDeleted, { document_id: "d", sub: "bob", email: "bob@x", workplace_fqdn: null },
    { id: "e1", now: new Date("2026-12-10T10:00:00Z"), actor: "alice" });
  assert.equal(event.twakeactor, "alice");
  assert.equal(event.time, "2026-12-10T10:00:00.000Z");
  assert.equal(makeEvent(EVENT_TYPES.documentDeleted, { id: "d" }, { id: "e", now: new Date() }).twakeactor, undefined);
});

test("a placement takes a host and a folder id, nothing else", () => {
  assert.deepEqual(parsePlacement("Alice.g.example:4680", "io-cozy-files-root"),
    { instance: "alice.g.example:4680", dir_id: "io-cozy-files-root" });
  assert.deepEqual(parsePlacement("alice.g.example:4680", "io.cozy.files.root-dir"),
    { instance: "alice.g.example:4680", dir_id: "io.cozy.files.root-dir" });
  assert.equal(parsePlacement("alice", "a/../b"), null);
  assert.equal(parsePlacement("alice", ".."), null);
  assert.equal(parsePlacement("alice/../x", "root"), null);
  assert.equal(parsePlacement("alice", "a?b=c"), null);
  assert.equal(parsePlacement(undefined, "root"), null);
});
