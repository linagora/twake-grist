import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, test } from "node:test";

import { ADMIN, Browser, createFromDrive, GRIST, INSTANCE } from "./helpers.ts";
import { listen } from "./rabbit.ts";

const RUN = Date.now().toString(36);
const alice = new Browser();
let events: Awaited<ReturnType<typeof listen>>;

const admin = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${GRIST}/twake-service${path}`, {
    method, headers: { ...ADMIN, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const psqlCommand = (process.env.GRIST_PSQL ??
  "docker compose -f stack/compose.yml exec -T grist-postgres psql -U grist -d grist").split(" ");
const psql = (sql: string) =>
  execFileSync(psqlCommand[0], [...psqlCommand.slice(1), "-tAc", sql], { encoding: "utf8" }).trim();

const mail = (uid: string) => `${uid}-${RUN}@grist-drive.test`;
const host = (uid: string) => INSTANCE(`${uid}-${RUN}`);
const person = async (uid: string, email = mail(uid)) =>
  assert.ok((await admin("POST", "/users/", { email, sub: `${uid}-${RUN}`, workplace_fqdn: host(uid) })).status < 300);
const change = (previous: string, email: string, asOf: string) =>
  admin("POST", "/users/email/", { previous_email: previous, email, as_of: asOf });
const logins = (email: string) => Number(psql(`SELECT count(*) FROM logins WHERE email = '${email}'`));
const rowsOf = (source: string) => psql(`SELECT email || ':' || workplace_fqdn || ':' || removed
  FROM twake_source_members WHERE source_id = '${source}' ORDER BY email, workplace_fqdn`).split("\n").filter(Boolean);

/** A new document in a drive that lists `members` at T0; `subs` reads who has the document */
async function driveDoc(name: string, members: { email: string, workplace_fqdn?: string, read_only?: boolean }[]) {
  const id = (await createFromDrive(alice, "alice", `${name}-${RUN}`)).body!.id;
  const placed = (e: any) => e.data?.id === id && e.data?.placement;
  const proof = (await events.events(placed)).find(placed).data.placement.proof;
  const source = `drive-${name}-${RUN}`;
  assert.equal((await admin("POST", `/documents/${id}/grants/`, {
    source_kind: "shared_drive", source_id: source, creation_proof: proof, owner_instance: INSTANCE("acme"),
    role: "editor", as_of: new Date().toISOString(),
  })).status, 201);
  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: source, members, as_of: T0,
  })).status, 200);
  const subs = async (): Promise<string[]> =>
    (await admin("GET", `/documents/${id}/`)).body.accessors.map((a: any) => a.sub);
  return { id, source, subs };
}

const T0 = "2026-12-20T10:00:00Z";
const T1 = "2026-12-20T11:00:00Z";
const T2 = "2026-12-20T12:00:00Z";
const T3 = "2026-12-20T13:00:00Z";

before(async () => { events = await listen("email-change"); });
after(() => events.close());

test("the account and the rows move to the new e-mail; the change that follows from the stack keeps the access",
  async () => {
    const [old, now] = [mail("bob"), `bob.new-${RUN}@grist-drive.test`];
    await person("bob");
    const name = psql(`SELECT u.name FROM users u JOIN logins l ON l.user_id = u.id WHERE l.email = '${old}'`);
    const drive = await driveDoc("moved", [{ email: old, workplace_fqdn: host("bob") }]);
    assert.ok((await drive.subs()).includes(`bob-${RUN}`));

    assert.deepEqual((await change(old, now, T1)).body, { changed: true });
    assert.equal(logins(old), 0);
    assert.equal(logins(now), 1);
    assert.equal(psql(`SELECT u.name FROM users u JOIN logins l ON l.user_id = u.id WHERE l.email = '${now}'`), name);
    assert.deepEqual(rowsOf(drive.source), [`${now}:${host("bob")}:false`]);

    assert.equal((await admin("POST", "/grants/members/", {
      source_kind: "shared_drive", source_id: drive.source, at: T2,
      add: [{ email: now, workplace_fqdn: host("bob") }], remove: [{ email: old }],
    })).status, 200);
    assert.ok((await drive.subs()).includes(`bob-${RUN}`));
    assert.deepEqual(rowsOf(drive.source).filter((r) => r.endsWith(":false")), [`${now}:${host("bob")}:false`]);
  });

test("the change from the stack first, then the route: one row, the access kept", async () => {
  const [old, now] = [mail("carl"), `carl.new-${RUN}@grist-drive.test`];
  await person("carl");
  const drive = await driveDoc("stack-first", [{ email: old, workplace_fqdn: host("carl") }]);
  assert.equal((await admin("POST", "/grants/members/", {
    source_kind: "shared_drive", source_id: drive.source, at: T1,
    add: [{ email: now, workplace_fqdn: host("carl") }], remove: [{ email: old }],
  })).status, 200);

  assert.deepEqual((await change(old, now, T2)).body, { changed: true });
  assert.deepEqual(rowsOf(drive.source), [`${now}:${host("carl")}:false`]);
  assert.ok((await drive.subs()).includes(`carl-${RUN}`));
});

test("the rows of both e-mails in one drive meet in one, with the stronger right", async () => {
  const [old, now] = [mail("lea"), `lea.new-${RUN}@grist-drive.test`];
  await person("lea");
  const drive = await driveDoc("meet", [
    { email: old, workplace_fqdn: host("lea"), read_only: false },
    { email: now, workplace_fqdn: host("lea"), read_only: true },
  ]);

  assert.deepEqual((await change(old, now, T1)).body, { changed: true });
  assert.deepEqual(rowsOf(drive.source), [`${now}:${host("lea")}:false`]);
  assert.equal(psql(`SELECT read_only FROM twake_source_members WHERE source_id = '${drive.source}'`), "f");
  assert.ok((await drive.subs()).includes(`lea-${RUN}`));
});

test("a list that still names the former e-mail makes no account at it and keeps the access", async () => {
  const [old, now] = [mail("dina"), `dina.new-${RUN}@grist-drive.test`];
  await person("dina");
  const drive = await driveDoc("old-list", [{ email: old, workplace_fqdn: host("dina") }]);
  assert.equal((await change(old, now, T1)).status, 200);

  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: drive.source, members: [{ email: old, workplace_fqdn: host("dina") }],
    as_of: T2,
  })).status, 200);
  assert.equal(logins(old), 0);
  assert.ok((await drive.subs()).includes(`dina-${RUN}`));
  assert.deepEqual(rowsOf(drive.source), [`${now}:${host("dina")}:false`]);
});

test("the end of a drive that names its owner at her former e-mail ends it for her account", async () => {
  const [old, now] = [mail("ola"), `ola.new-${RUN}@grist-drive.test`];
  await person("ola");
  const drive = await driveDoc("old-owner", [{ email: old, workplace_fqdn: host("ola") }]);
  assert.equal((await change(old, now, T1)).status, 200);

  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "shared_drive", source_id: drive.source, members: [], owner: { email: old }, as_of: T2,
  })).status, 200);
  assert.equal(logins(old), 0);
  assert.deepEqual(rowsOf(drive.source), [`${now}:${host("ola")}:true`]);
  assert.ok((await drive.subs()).includes(`ola-${RUN}`));
});

/** A drive of `uid` in the site of an organization of its own, recorded with `ownerEmail` */
async function teamDrive(label: string, uid: string, ownerEmail: string) {
  const organization = `${label}-${RUN}`;
  assert.equal((await admin("PUT", `/sites/${organization}/`, { name: label })).status, 201);
  await admin("POST", `/sites/${organization}/members/`, { add: [mail(uid)], at: T0 });
  const name = `drive-${label}-${RUN}`;
  const made = await admin("PUT", `/drives/${name}/`, {
    instance: `https://${host(uid)}/`, organization_id: organization, owner_email: ownerEmail, name,
    root_id: `${name}-root`, at: T0,
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const ws = made.body.workspace_id as number;
  return {
    revoke: (at: string) =>
      admin("POST", `/drives/${name}/remove`, { instance: `https://${host(uid)}/`, at, reason: "revoked" }),
    owners: () => psql(`SELECT l.email FROM acl_rules a JOIN groups g ON g.id = a.group_id
      JOIN group_users gu ON gu.group_id = g.id JOIN logins l ON l.user_id = gu.user_id
      WHERE a.workspace_id = ${ws} AND g.name = 'owners'`).split("\n").filter(Boolean),
  };
}

test("the owner of a drive of a team site keeps its workspace when she stops sharing it after a change of e-mail",
  async () => {
    const [old, now] = [mail("ugo"), `ugo.new-${RUN}@grist-drive.test`];
    await person("ugo");
    const drive = await teamDrive("owner-before", "ugo", old);
    assert.equal((await change(old, now, T1)).status, 200);

    assert.equal((await drive.revoke(T2)).status, 200);
    assert.equal(logins(old), 0);
    assert.ok(drive.owners().includes(now));
  });

test("a drive told by the former e-mail of its owner is hers at the current one", async () => {
  const [old, now] = [mail("vic"), `vic.new-${RUN}@grist-drive.test`];
  await person("vic");
  assert.equal((await change(old, now, T1)).status, 200);
  const drive = await teamDrive("owner-after", "vic", old);

  assert.equal((await drive.revoke(T2)).status, 200);
  assert.equal(logins(old), 0);
  assert.ok(drive.owners().includes(now));
});

/** The site of an organization of its own that `email` joined at T0 */
async function siteJoinedBy(label: string, email: string) {
  const sites = `/sites/${label}-${RUN}/`;
  assert.equal((await admin("PUT", sites, { name: label })).status, 201);
  const members = (body: object) => admin("POST", `${sites}members/`, body);
  await members({ add: [email], at: T0 });
  return { members, list: async () => (await admin("GET", sites)).body.members as string[] };
}
const BETWEEN = "2026-12-20T10:30:00Z";

test("an arrival in a site played again late with the former e-mail makes no account at it", async () => {
  const [old, now] = [mail("wen"), `wen.new-${RUN}@grist-drive.test`];
  await person("wen");
  const site = await siteJoinedBy("replayed", old);
  assert.equal((await change(old, now, T1)).status, 200);

  assert.equal((await site.members({ add: [old], at: T0 })).status, 200);
  assert.equal(logins(old), 0);
  assert.deepEqual(await site.list(), [now]);
});

test("a departure from a site told late with the former e-mail takes the person out", async () => {
  const [old, now] = [mail("xia"), `xia.new-${RUN}@grist-drive.test`];
  await person("xia");
  const site = await siteJoinedBy("left-late", old);
  assert.equal((await change(old, now, T1)).status, 200);

  assert.equal((await site.members({ remove: [old], at: BETWEEN })).status, 200);
  assert.deepEqual(await site.list(), []);
});

test("a departure from a site before a change of e-mail is not undone by an older arrival played again", async () => {
  const [old, now] = [mail("yan"), `yan.new-${RUN}@grist-drive.test`];
  await person("yan");
  const site = await siteJoinedBy("left-before", old);
  await site.members({ remove: [old], at: BETWEEN });
  assert.equal((await change(old, now, T1)).status, 200);

  assert.equal((await site.members({ add: [old], at: T0 })).status, 200);
  assert.deepEqual(await site.list(), []);
  assert.equal(logins(old), 0);
  assert.equal(logins(now), 1);
});

test("a user.created played again with the former e-mail makes no account at it", async () => {
  const [old, now] = [mail("mo"), `mo.new-${RUN}@grist-drive.test`];
  await person("mo");
  assert.equal((await change(old, now, T1)).status, 200);
  const again = await admin("POST", "/users/", { email: old, sub: `mo-${RUN}`, workplace_fqdn: host("mo") });
  assert.deepEqual([again.status, again.body?.created], [200, false]);
  assert.deepEqual([logins(old), logins(now)], [0, 1]);
  assert.equal(psql(`SELECT count(*) FROM users
    WHERE lower(options::jsonb -> 'ssoExtraInfo' ->> 'workplaceFqdn') = lower('${host("mo")}')`), "1");
});

test("a user.created of another sub at the former e-mail is refused and writes nothing", async () => {
  const [old, now] = [mail("quin"), `quin.new-${RUN}@grist-drive.test`];
  await person("quin");
  assert.equal((await change(old, now, T1)).status, 200);

  const other = await admin("POST", "/users/", { email: old, sub: `rae-${RUN}`, workplace_fqdn: host("rae") });
  assert.equal(other.status, 409);
  assert.deepEqual([logins(old), logins(now)], [0, 1]);
  assert.equal(psql(`SELECT u.options::jsonb -> 'ssoExtraInfo' ->> 'sub' FROM users u
    JOIN logins l ON l.user_id = u.id WHERE l.email = '${now}'`), `quin-${RUN}`);
});

test("a copy whose event names the former e-mail is made by her account", async () => {
  const [old, now] = [mail("pia"), `pia.new-${RUN}@grist-drive.test`];
  await person("pia");
  const drive = await driveDoc("copy-from", [{ email: old, workplace_fqdn: host("pia") }]);
  assert.equal((await change(old, now, T1)).status, 200);

  const copy = await admin("POST", `/documents/${drive.id}/copies/`, {
    key: `${host("pia")}:copy-${RUN}`, author_instance: host("pia"), author_email: old, title: "Copy",
  });
  assert.equal(copy.status, 201, JSON.stringify(copy.body));
  assert.deepEqual((await admin("GET", `/documents/${copy.body.id}/`)).body.owners.map((o: any) => o.sub), [`pia-${RUN}`]);
});

test("a gesture whose event names the former e-mail is applied by her account", async () => {
  const [old, now] = [mail("rob"), `rob.new-${RUN}@grist-drive.test`];
  await person("rob");
  const drive = await driveDoc("gesture-from", [{ email: old, workplace_fqdn: host("rob") }]);
  const mine = (await admin("POST", `/documents/${drive.id}/copies/`, {
    key: `${host("rob")}:mine-${RUN}`, author_instance: host("rob"), author_email: old,
  })).body.id;
  assert.equal((await change(old, now, T1)).status, 200);

  const renamed = await admin("POST", `/documents/${mine}/gestures/apply/`, {
    field: "title", title: "Renamed", as_of: T2, author_instance: host("rob"), author_email: old,
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal((await admin("GET", `/documents/${mine}/`)).body.title, "Renamed");
});

test("a move whose event names the former e-mail is applied by her account", async () => {
  const [old, now] = [mail("sue"), `sue.new-${RUN}@grist-drive.test`];
  await person("sue");
  const drive = await driveDoc("move-from", [{ email: old, workplace_fqdn: host("sue") }]);
  const mine = (await admin("POST", `/documents/${drive.id}/copies/`, {
    key: `${host("sue")}:move-${RUN}`, author_instance: host("sue"), author_email: old,
  })).body.id;
  assert.equal((await change(old, now, T1)).status, 200);

  const moved = await admin("POST", `/documents/${mine}/gestures/apply/`, {
    field: "move", as_of: T2, author_instance: host("sue"), author_email: old,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
});

test("a group: the removal that names the new e-mail takes the row", async () => {
  const [old, now] = [mail("erik"), `erik.new-${RUN}@grist-drive.test`];
  const group = `group-${RUN}`;
  assert.equal((await admin("PUT", "/grants/members/", {
    source_kind: "group", source_id: group, members: [{ email: old, sub: `erik-${RUN}` }], as_of: T0,
  })).status, 200);
  assert.equal((await change(old, now, T1)).status, 200);
  assert.deepEqual(rowsOf(group), [`${now}::false`]);

  assert.equal((await admin("POST", "/grants/members/", {
    source_kind: "group", source_id: group, at: T2, add: [], remove: [{ email: now }],
  })).status, 200);
  assert.deepEqual(rowsOf(group), [`${now}::true`]);
});

test("the new e-mail already has another account: 409, and nothing is written", async () => {
  const [old, now] = [mail("fay"), mail("fay2")];
  await person("fay");
  await person("fay2");
  const drive = await driveDoc("two-accounts", [{ email: old, workplace_fqdn: host("fay") }]);

  const res = await change(old, now, T1);
  assert.equal(res.status, 409);
  assert.equal(logins(old), 1);
  assert.equal(logins(now), 1);
  assert.deepEqual(rowsOf(drive.source), [`${old}:${host("fay")}:false`]);
  assert.equal(psql(`SELECT count(*) FROM twake_email_changes WHERE previous_email = '${old}'`), "0");
});

test("the same e-mail in another case changes nothing", async () => {
  await person("gus");
  const res = await change(mail("gus").toUpperCase(), mail("gus"), T1);
  assert.deepEqual(res.body, { changed: false });
  assert.equal(logins(mail("gus")), 1);
  assert.equal(psql(`SELECT count(*) FROM twake_email_changes WHERE email = '${mail("gus")}'`), "0");
});

test("a change received twice, or another one of the same date, does nothing more", async () => {
  const [old, now] = [mail("hal"), `hal.new-${RUN}@grist-drive.test`];
  await person("hal");
  assert.deepEqual((await change(old, now, T1)).body, { changed: true });
  assert.deepEqual((await change(old, now, T1)).body, { changed: false });
  assert.deepEqual((await change(old, `hal.other-${RUN}@grist-drive.test`, T1)).body, { changed: false });
  assert.equal(logins(now), 1);
});

test("B to C received before A to B ends at C", async () => {
  const [a, b, c] = [mail("ida"), `ida.b-${RUN}@grist-drive.test`, `ida.c-${RUN}@grist-drive.test`];
  await person("ida");
  const drive = await driveDoc("chain", [{ email: a, workplace_fqdn: host("ida") }]);
  assert.deepEqual((await change(b, c, T2)).body, { changed: true });
  assert.equal(logins(a), 1);
  assert.deepEqual((await change(a, b, T1)).body, { changed: true });
  assert.deepEqual([logins(a), logins(b), logins(c)], [0, 0, 1]);
  assert.deepEqual(rowsOf(drive.source), [`${c}:${host("ida")}:false`]);
  assert.ok((await drive.subs()).includes(`ida-${RUN}`));
});

test("A to B then B to A ends at A, in either order of arrival", async () => {
  for (const [uid, order] of [["jo", "in order"], ["kim", "out of order"]] as const) {
    const [a, b] = [mail(uid), `${uid}.b-${RUN}@grist-drive.test`];
    await person(uid);
    const there = () => change(a, b, T1), back = () => change(b, a, T3);
    if (order === "in order") { await there(); await back(); } else { await back(); await there(); }
    assert.deepEqual([logins(a), logins(b)], [1, 0], order);
    // A list that names either e-mail is read at A
    const drive = await driveDoc(`back-${uid}`, [{ email: b, workplace_fqdn: host(uid) }]);
    assert.deepEqual(rowsOf(drive.source), [`${a}:${host(uid)}:false`], order);
  }
});

// Grist keeps the sub the SSO gives at each sign-in, which need not be the identifier of the directory
const signedInAs = (email: string, sub: string) => psql(`UPDATE users u
  SET options = jsonb_set(u.options::jsonb, '{ssoExtraInfo,sub}', '"${sub}"')::json
  FROM logins l WHERE l.user_id = u.id AND l.email = '${email}'`);

test("a user.created of a person who signs in with another sub is taken", async () => {
  await person("nan");
  signedInAs(mail("nan"), `sso-nan-${RUN}`);
  const again = await admin("POST", "/users/", { email: mail("nan"), sub: `nan-${RUN}`, workplace_fqdn: host("nan") });
  assert.deepEqual([again.status, again.body?.created], [200, false]);
});

test("her own user.created played again after her change is taken, whatever the sub she signs in with", async () => {
  const [old, now] = [mail("oli"), `oli.new-${RUN}@grist-drive.test`];
  await person("oli");
  signedInAs(old, `sso-oli-${RUN}`);
  assert.equal((await change(old, now, T1)).status, 200);
  const again = await admin("POST", "/users/", { email: old, sub: `oli-${RUN}`, workplace_fqdn: host("oli") });
  assert.deepEqual([again.status, again.body?.created], [200, false]);
  assert.deepEqual([logins(old), logins(now)], [0, 1]);
  // Without an instance nothing says it is her
  assert.equal((await admin("POST", "/users/", { email: old, sub: `oli-${RUN}` })).status, 409);
});

test("a session opened before the change stays hers, at the new e-mail", async () => {
  const gina = new Browser();
  await gina.login(`${GRIST}/`, "gina");
  // No redirect followed: the SSO would sign her in again
  const active = async () => (await (await gina.request(`${GRIST}/api/session/access/active`)).json()).user;
  const { id, email: old } = await active();
  const now = `gina.new-${RUN}@grist-drive.test`;
  assert.equal((await change(old, now, new Date().toISOString())).status, 200);
  try {
    const user = await active();
    assert.deepEqual([user.id, user.email], [id, now]);
    assert.equal(logins(old), 0);
  } finally {
    // The other suites sign her in
    await change(now, old, new Date().toISOString());
  }
});

const inContainer = (command: string | undefined, service: string, args: string[]) => {
  const [bin, ...rest] = (command ?? `docker compose -f stack/compose.yml exec -T ${service}`).split(" ");
  return execFileSync(bin, [...rest, ...args], { encoding: "utf8" });
};
const inSessionStore = (sql: string) => inContainer(process.env.GRIST_EXEC, "grist", ["node", "-e",
  `const { Database } = require("/grist/node_modules/@gristlabs/sqlite3");
  new Database(process.env.GRIST_INST_DIR + "/grist-sessions.db").run(${JSON.stringify(sql)}, (e) => { if (e) throw e; });`]);
// The e-mail the SSO gives at the next sign-in
const setSsoMail = (uid: string, email: string) => inContainer(process.env.LDAP_EXEC, "openldap", ["sh", "-c",
  `BASE="dc=$(echo "$LDAP_DOMAIN" | sed 's/\\./,dc=/g')"
  auth() { "$@" -x -H ldap://localhost -D "cn=admin,$BASE" -w "$LDAP_ADMIN_PASSWORD"; }
  DN=$(auth ldapsearch -LLL -o ldif-wrap=no -b "$BASE" uid=${uid} dn | sed -n 's/^dn: //p')
  printf 'dn: %s\\nchangetype: modify\\nreplace: mail\\nmail: ${email}\\n' "$DN" | auth ldapmodify`]);

test("sessions that cannot be renamed do not undo the change", async (t) => {
  const gina = new Browser();
  await gina.login(`${GRIST}/`, "gina");
  const { id, email: old } = (await (await gina.request(`${GRIST}/api/session/access/active`)).json()).user;
  const doc = (await createFromDrive(gina, "gina", `unrenamed-${RUN}`)).body!.id;
  const now = `gina.other-${RUN}@grist-drive.test`;
  inSessionStore("CREATE TRIGGER twake_test BEFORE UPDATE OF sess ON sessions BEGIN SELECT RAISE(ABORT, 'no'); END");
  try {
    await t.test("the change answers 200 and the account is at the new e-mail", async () => {
      const res = await change(old, now, new Date().toISOString());
      assert.deepEqual([res.status, res.body], [200, { changed: true }]);
      assert.deepEqual([logins(old), logins(now)], [0, 1]);
    });
    await t.test("she signs in again at the new e-mail and has her account and her document", async () => {
      setSsoMail("gina", now);
      const again = new Browser();
      await again.login(`${GRIST}/`, "gina");
      const user = (await (await again.request(`${GRIST}/api/session/access/active`)).json()).user;
      assert.deepEqual([user.id, user.email], [id, now]);
      assert.equal((await again.request(`${GRIST}/api/docs/${doc}`)).status, 200);
    });
  } finally {
    inSessionStore("DROP TRIGGER twake_test");
    setSsoMail("gina", old);
    await change(now, old, new Date().toISOString());
  }
});
