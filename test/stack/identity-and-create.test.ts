import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

let events: Awaited<ReturnType<typeof listen>>;
before(async () => { events = await listen("identity-and-create"); });
after(() => events.close());

test("the twake routes answer, and the admin ones only with the token", async () => {
  assert.equal((await fetch(`${GRIST}/twake-service/health`)).status, 200);
  const res = await fetch(`${GRIST}/twake-service/users/`, { method: "POST" });
  assert.equal(res.status, 401);
  const wrong = await fetch(`${GRIST}/twake-service/users/`, { method: "POST", headers: { authorization: "Bearer nope" } });
  assert.equal(wrong.status, 401);
});

test("a person is made in advance, once", async () => {
  const body = JSON.stringify({ sub: "carol", email: "carol@grist-drive.test", workplace_fqdn: INSTANCE("carol"), organization_id: "acme", name: "Carol Petit" });
  const call = () => fetch(`${GRIST}/twake-service/users/`, { method: "POST", headers: { ...ADMIN, "content-type": "application/json" }, body });
  const first = await call();
  assert.ok([200, 201].includes(first.status), `status ${first.status}`);
  const again = await call();
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { id: (await first.json()).id, created: false });
});

test("a person without sub or e-mail is refused", async () => {
  const res = await fetch(`${GRIST}/twake-service/users/`, { method: "POST", headers: { ...ADMIN, "content-type": "application/json" }, body: JSON.stringify({ email: "x@grist-drive.test" }) });
  assert.equal(res.status, 400);
});

test("Create > Grist in a folder of Drive: a page, whose post makes the document and says where its pointer goes", async () => {
  const alice = new Browser();
  const { page, body } = await createFromDrive(alice, "alice", "dir-of-alice");
  assert.equal(page.status, 200);
  assert.ok(body, "the post made no document");
  assert.match(new URL(body.url).pathname, /^\/o\/[\w-]+\/[\w-]+/, `opens ${body.url}`);
  const created = (await events.events((e) => e.data?.placement?.dir_id === "dir-of-alice"))
    .find((e) => e.data?.placement?.dir_id === "dir-of-alice");
  assert.equal(created?.data.id, body.id);
  assert.ok(created, "no document.created with a placement");
  assert.equal(created.type, "com.twake.grist.document.created.v1");
  const { proof, ...placement } = created.data.placement;
  assert.deepEqual(placement, { instance: INSTANCE("alice"), dir_id: "dir-of-alice" });
  assert.ok(proof.length >= 40, "a creation proof");
  assert.equal(created.data.creator, "alice");
  assert.equal(created.twakeactor, "alice");
  // The pointer carries the id of the document: the open route of the manifest opens it, in its site
  for (const path of [`/twake/open/${created.data.id}`]) {
    const { res } = await alice.go(`${GRIST}${path}`);
    assert.equal(res.status, 200, `${path} gave ${res.status}`);
    assert.match(await res.text(), new RegExp(created.data.id.slice(0, 12)), path);
  }
});

test("a placement that is not a host and a folder id is refused", async () => {
  const bob = new Browser();
  await bob.login(`${GRIST}/`, "bob");
  const res = await bob.request(`${GRIST}/twake/api/documents`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: GRIST, "x-requested-with": "XMLHttpRequest" },
    body: JSON.stringify({ instance: "bob/../x", dir_id: "d" }),
  });
  assert.equal(res.status, 400);
});

test("only Grist itself creates: the page alone creates nothing, a post from elsewhere or without the header is refused", async () => {
  const bob = new Browser();
  await bob.login(`${GRIST}/twake/new?instance=${INSTANCE("bob")}&dir_id=page-only`, "bob");
  const post = (headers: Record<string, string>) => bob.request(`${GRIST}/twake/api/documents`, {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ instance: INSTANCE("bob"), dir_id: "page-only" }),
  });
  assert.equal((await post({ origin: "https://evil.example", "x-requested-with": "XMLHttpRequest" })).status, 403);
  assert.equal((await post({ origin: GRIST })).status, 403);
  const created = await events.events((e) => e.data?.placement?.dir_id === "page-only", 1500);
  assert.deepEqual(created.filter((e) => e.data?.placement?.dir_id === "page-only"), []);
});

test("the admin routes are not under the prefix of the browser", async () => {
  assert.equal((await fetch(`${GRIST}/twake-service/new?instance=x&dir_id=y`)).status, 404);
});
