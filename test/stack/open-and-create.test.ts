import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST } from "./helpers.ts";
import { listen } from "./rabbit.ts";

// alice and bob are people of acme, dave of beta (stack/lemonldap/render.py)
const ACME = "acme";
let events: Awaited<ReturnType<typeof listen>>;
const alice = new Browser();
let docId: string;

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const asGrist = { origin: GRIST, "x-requested-with": "XMLHttpRequest" };

before(async () => {
  events = await listen("create-in-site");
  const site = await admin("PUT", `/sites/${ACME}/`, { name: "Acme" });
  assert.ok([200, 201].includes(site.status), JSON.stringify(site.body));
  await admin("POST", `/sites/${ACME}/members/`, {
    add: ["alice@grist-drive.test", "bob@grist-drive.test"], at: new Date().toISOString(),
  });
  await createFromDrive(alice, "alice", "create-in-site");
  docId = (await events.events((e) => e.data?.placement?.dir_id === "create-in-site"))
    .find((e) => e.data?.placement?.dir_id === "create-in-site").data.id;
});
after(() => events.close());

test("Create > Grist puts the document in the personal site of its creator, even in an organization with a site", async () => {
  const res = await alice.request(`${GRIST}/o/docs/api/docs/${docId}`, { headers: asGrist });
  const doc = await res.json();
  assert.match(doc.workspace.org.domain, /^docs/);
  assert.equal(doc.access, "owners");
});

test("the open route of a pointer leads to the document in its site, personal or team", async (t) => {
  const first = await alice.request(`${GRIST}/twake/open/${docId}?twake-share=1`);
  assert.equal(first.status, 302);
  const to = new URL(first.headers.get("location")!);
  assert.match(to.pathname, /^\/o\/docs/);
  assert.equal(to.searchParams.get("twake-share"), "1");
  assert.equal((await alice.go(to)).res.status, 200);
  // A document of a team site, which /doc/<id> does not find
  const api = async (method: string, path: string, body?: unknown) => (await alice.request(`${GRIST}${path}`, {
    method, headers: { ...asGrist, "content-type": "application/json" }, body: body && JSON.stringify(body),
  })).json();
  const domain = `open-${Date.now().toString(36)}`;
  const made = await alice.request(`${GRIST}/api/orgs`, {
    method: "POST", headers: { ...asGrist, "content-type": "application/json" }, body: JSON.stringify({ name: "Open", domain }),
  });
  // Where only the service makes team sites (GRIST_ORG_CREATION_ANYONE=false), a person cannot make this fixture
  if (made.status === 403) { return t.skip("a person may not make a team site here"); }
  const org = await made.json();
  const ws = await api("POST", `/api/orgs/${org}/workspaces`, { name: "alice" });
  const teamDoc = await api("POST", `/api/workspaces/${ws}/docs`, { name: "Team document" });
  const team = new URL((await alice.request(`${GRIST}/twake/open/${teamDoc}`)).headers.get("location")!);
  assert.match(team.pathname, new RegExp(`^/o/${domain}/`));
  assert.equal((await alice.go(team)).res.status, 200);
});

test("a group of the organization of the owner may be shared with, one of another organization may not", async () => {
  const post = (organization_id: string) => alice.request(`${GRIST}/twake/api/documents/${docId}/grants`, {
    method: "POST", headers: { ...asGrist, "content-type": "application/json" },
    body: JSON.stringify({ organization_id, external_id: "unknown-group", role: "viewers" }),
  });
  assert.equal((await post("beta")).status, 403);
  // The group is not in the directory: refused for that reason, not for its organization
  assert.notEqual((await post(ACME)).status, 403);
  // Out of the site of her organization, the owner of a personal document no longer reaches its groups
  const member = (change: string) => admin("POST", `/sites/${ACME}/members/`,
    { [change]: ["alice@grist-drive.test"], at: new Date().toISOString() });
  assert.equal((await member("remove")).status, 200);
  try {
    assert.equal((await post(ACME)).status, 403);
  } finally {
    assert.equal((await member("add")).status, 200);
  }
  // Out of it with her account still enabled, as her organization at her login says acme: refused all the same
  const psql = (process.env.GRIST_PSQL ??
    "docker compose -f stack/compose.yml exec -T grist-postgres psql -U grist -d grist").split(" ");
  execFileSync(psql[0], [...psql.slice(1), "-tAc", `DELETE FROM group_users gu USING groups g, acl_rules a, orgs o
    WHERE o.domain = '${(await admin("GET", `/sites/${ACME}/`)).body.domain}' AND a.org_id = o.id AND a.group_id = g.id
      AND g.name = 'members' AND gu.group_id = g.id
      AND gu.user_id = (SELECT user_id FROM logins WHERE email = 'alice@grist-drive.test')`]);
  try {
    assert.equal((await post(ACME)).status, 403);
  } finally {
    assert.equal((await member("add")).status, 200);
  }
});
