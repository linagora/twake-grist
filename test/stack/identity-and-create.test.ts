import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { ADMIN, Browser, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

let events: Awaited<ReturnType<typeof listen>>;
before(async () => { events = await listen("identity-and-create"); });
after(() => events.close());

test("the twake routes answer, and the admin ones only with the token", async () => {
  assert.equal((await fetch(`${GRIST}/twake/health`)).status, 200);
  const res = await fetch(`${GRIST}/twake/users/`, { method: "POST" });
  assert.equal(res.status, 401);
  const wrong = await fetch(`${GRIST}/twake/users/`, { method: "POST", headers: { authorization: "Bearer nope" } });
  assert.equal(wrong.status, 401);
});

test("a person is made in advance, once", async () => {
  const body = JSON.stringify({ sub: "carol", email: "carol@grist-drive.test", workplace_fqdn: INSTANCE("carol"), organization_id: "acme", name: "Carol Petit" });
  const call = () => fetch(`${GRIST}/twake/users/`, { method: "POST", headers: { ...ADMIN, "content-type": "application/json" }, body });
  const first = await call();
  assert.ok([200, 201].includes(first.status), `status ${first.status}`);
  const again = await call();
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { id: (await first.json()).id, created: false });
});

test("a person without sub or e-mail is refused", async () => {
  const res = await fetch(`${GRIST}/twake/users/`, { method: "POST", headers: { ...ADMIN, "content-type": "application/json" }, body: JSON.stringify({ email: "x@grist-drive.test" }) });
  assert.equal(res.status, 400);
});

test("Create > Grist in a folder of Drive opens a new document and says where its pointer goes", async () => {
  const alice = new Browser();
  const start = `${GRIST}/twake/new?instance=${INSTANCE("alice")}&dir_id=dir-of-alice`;
  const { url } = await alice.login(start, "alice");
  assert.match(url.pathname, /^\/o\/[\w-]+\/[\w-]+/, `ended on ${url.href}`);
  const created = (await events.events((e) => e.data?.placement)).find((e) => e.data?.placement);
  assert.ok(created, "no document.created with a placement");
  assert.equal(created.type, "com.twake.grist.document.created.v1");
  const { proof, ...placement } = created.data.placement;
  assert.deepEqual(placement, { instance: INSTANCE("alice"), dir_id: "dir-of-alice" });
  assert.ok(proof.length >= 40, "a creation proof");
  assert.equal(created.data.creator, "alice");
  assert.equal(created.twakeactor, "alice");
  // The pointer carries the id of the document: it opens the document, with or without the site in the path
  for (const path of [`/o/docs/${created.data.id}`, `/doc/${created.data.id}`]) {
    const { res } = await alice.go(`${GRIST}${path}`);
    assert.equal(res.status, 200, `${path} gave ${res.status}`);
    assert.match(await res.text(), new RegExp(created.data.id.slice(0, 12)), path);
  }
});

test("a placement that is not a host and a folder id is refused", async () => {
  const bob = new Browser();
  const { res } = await bob.login(`${GRIST}/twake/new?instance=bob/../x&dir_id=d`, "bob");
  assert.equal(res.status, 400);
});
