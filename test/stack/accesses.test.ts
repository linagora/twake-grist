import assert from "node:assert/strict";
import { before, test } from "node:test";

import { Browser, createFromDrive, GRIST } from "./helpers.ts";

const alice = new Browser();
const erin = new Browser();
const dave = new Browser();
let docId: string;
const json = { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" };

before(async () => {
  await erin.login(`${GRIST}/`, "erin");
  await dave.login(`${GRIST}/`, "dave");
  docId = (await createFromDrive(alice, "alice", "accesses")).body!.id;
  const res = await alice.request(`${GRIST}/o/docs/api/docs/${docId}/access`, {
    method: "PATCH", headers: json, body: JSON.stringify({ delta: { users: { "erin@grist-drive.test": "viewers" } } }),
  });
  assert.equal(res.status, 200);
});

const read = (who: Browser) => who.request(`${GRIST}/twake-ui/api/documents/${docId}/accesses`);

test("P9: a viewer reads every access of the document, not only her own", async () => {
  const res = await read(erin);
  assert.equal(res.status, 200);
  const emails = (await res.json()).users.filter((u: any) => u.access).map((u: any) => u.email).sort();
  assert.deepEqual(emails, ["alice@grist-drive.test", "erin@grist-drive.test"]);
});

test("the document named as in the address of Grist, by the start of its id, gives the same accesses", async () => {
  const short = docId.slice(0, 12);
  const [full, byUrl] = await Promise.all([read(erin), erin.request(`${GRIST}/twake-ui/api/documents/${short}/accesses`)]);
  assert.equal(byUrl.status, 200);
  assert.deepEqual(await byUrl.json(), await full.json());
});

test("only the people with an access are given, not the guests of the site", async () => {
  const users = (await (await read(erin)).json()).users;
  assert.ok(users.every((u: any) => u.access), JSON.stringify(users.map((u: any) => [u.email, u.access])));
});

test("the public link gives no read of the accesses: dave reads the document, not who has it", async () => {
  await alice.request(`${GRIST}/o/docs/api/docs/${docId}/access`, {
    method: "PATCH", headers: json, body: JSON.stringify({ delta: { users: { "everyone@getgrist.com": "viewers" } } }),
  });
  try {
    assert.equal((await dave.request(`${GRIST}/o/docs/api/docs/${docId}`, { headers: json })).status, 200);
    assert.equal((await read(dave)).status, 403);
  } finally {
    await alice.request(`${GRIST}/o/docs/api/docs/${docId}/access`, {
      method: "PATCH", headers: json, body: JSON.stringify({ delta: { users: { "everyone@getgrist.com": null } } }),
    });
  }
});

test("someone without the document reads nothing", async () => {
  assert.notEqual((await read(dave)).status, 200);
  assert.equal((await fetch(`${GRIST}/twake-ui/api/documents/${docId}/accesses`)).status, 401);
});

test("a viewer still cannot change them: Grist refuses", async () => {
  const res = await erin.request(`${GRIST}/o/docs/api/docs/${docId}/access`, {
    method: "PATCH", headers: json, body: JSON.stringify({ delta: { users: { "dave@grist-drive.test": "viewers" } } }),
  });
  assert.equal(res.status, 403);
});
