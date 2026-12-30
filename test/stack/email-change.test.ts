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

before(async () => { events = await listen("email-change"); });
after(() => events.close());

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
