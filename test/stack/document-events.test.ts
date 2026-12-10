import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { Browser, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

let events: Awaited<ReturnType<typeof listen>>;
const alice = new Browser();
let docId: string;

/** The API of Grist as the person of the browser: the session cookie, and the origin Grist trusts */
const api = (method: string, path: string, body?: unknown) => alice.request(`${GRIST}/o/docs/api${path}`, {
  method,
  headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

before(async () => {
  events = await listen("document-events");
  await alice.login(`${GRIST}/twake/new?instance=${INSTANCE("alice")}&dir_id=events`, "alice");
  const created = (await events.events((e) => e.data?.placement?.dir_id === "events"))
    .find((e) => e.data?.placement?.dir_id === "events");
  docId = created.data.document_id;
});
after(() => events.close());

const next = async (type: string) =>
  (await events.events((e) => e.type === type && e.data.document_id === docId))
    .find((e) => e.type === type && e.data.document_id === docId);

test("renamed in Grist: document.updated", async () => {
  const res = await api("PATCH", `/docs/${docId}`, { name: "Budget" });
  assert.equal(res.status, 200, await res.text());
  const event = await next("com.twake.grist.document.updated.v1");
  assert.ok(event, "no document.updated");
  assert.equal(event.data.actor.email, "alice@grist-drive.test");
});

test("access changed in Grist: access.updated", async () => {
  const res = await api("PATCH", `/docs/${docId}/access`, { delta: { users: { "bob@grist-drive.test": "viewers" } } });
  assert.equal(res.status, 200, await res.text());
  assert.ok(await next("com.twake.grist.access.updated.v1"), "no access.updated");
});

test("trashed then restored in Grist", async () => {
  assert.equal((await api("POST", `/docs/${docId}/remove`)).status, 200);
  assert.ok(await next("com.twake.grist.document.trashed.v1"), "no document.trashed");
  assert.equal((await api("POST", `/docs/${docId}/unremove`)).status, 200);
  assert.ok(await next("com.twake.grist.document.restored.v1"), "no document.restored");
});
