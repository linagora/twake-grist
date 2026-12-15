import assert from "node:assert/strict";
import { test } from "node:test";

import { EVENT_TYPES, eventOfAudit, parsePlacement } from "../../ext/app/server/lib/twake/events.ts";

const at = { id: "e1", now: new Date("2026-12-10T10:00:00Z") };

test("a rename gives document.updated with the id of the document", () => {
  const event = eventOfAudit("document.rename", {
    previous: { document: { id: "doc1", name: "A" } },
    current: { document: { id: "doc1", name: "B" } },
  }, "alice@grist-drive.test", at);
  assert.deepEqual(event, {
    specversion: "1.0", id: "e1", source: "grist", type: EVENT_TYPES.documentUpdated,
    time: "2026-12-10T10:00:00.000Z",
    data: { document_id: "doc1", actor: { email: "alice@grist-drive.test" } },
  });
});

test("a duplicate gives document.created for the copy", () => {
  const event = eventOfAudit("document.duplicate", {
    original: { document: { id: "src" } },
    duplicate: { document: { id: "copy" } },
    options: { as_template: false },
  }, null, at);
  assert.equal(event?.type, EVENT_TYPES.documentCreated);
  assert.deepEqual(event?.data, { document_id: "copy" });
});

test("trash, restore, delete and access changes are passed on", () => {
  const details = { document: { id: "d" } };
  assert.equal(eventOfAudit("document.move_to_trash", details, null, at)?.type, EVENT_TYPES.documentTrashed);
  assert.equal(eventOfAudit("document.restore_from_trash", details, null, at)?.type, EVENT_TYPES.documentRestored);
  assert.equal(eventOfAudit("document.delete", details, null, at)?.type, EVENT_TYPES.documentDeleted);
  assert.equal(eventOfAudit("document.change_access", details, null, at)?.type, EVENT_TYPES.accessUpdated);
});

test("actions Drive does not show give nothing", () => {
  assert.equal(eventOfAudit("document.open", { document: { id: "d" } }, null, at), null);
  assert.equal(eventOfAudit("document.modify", { document: { id: "d" } }, null, at), null);
  assert.equal(eventOfAudit("document.rename", {}, null, at), null);
});

test("a placement takes a host and a folder id, nothing else", () => {
  assert.deepEqual(parsePlacement("Alice.g.example:4680", "io-cozy-files-root"),
    { instance: "alice.g.example:4680", dir_id: "io-cozy-files-root" });
  assert.equal(parsePlacement("alice/../x", "root"), null);
  assert.equal(parsePlacement("alice", "a?b=c"), null);
  assert.equal(parsePlacement(undefined, "root"), null);
});
