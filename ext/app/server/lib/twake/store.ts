import { ApiError } from "app/common/ApiError";
import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { bareInstance } from "app/server/lib/twake/events";
import { limiter } from "app/server/lib/twake/limit";

import { EntityManager } from "typeorm";

const inTurn = limiter(3);

/**
 * A transaction of the extension, three at a time in the process. Its body may call Grist, which takes a second
 * connection of the pool (10 by default) while the first is held: ten at once would each wait for an eleventh.
 */
export const inTransaction = <T>(db: HomeDBManager, body: (m: EntityManager) => Promise<T>): Promise<T> =>
  inTurn(() => db.connection.transaction(body));

/**
 * The state of the extension, in the home database of Grist, next to its
 * tables. Grist runs a closed list of migrations: these tables are made at
 * startup, and only on Postgres, which both deployments use.
 */
const TABLES = [
  `CREATE TABLE IF NOT EXISTS twake_gestures (
    doc_id varchar PRIMARY KEY,
    title_at timestamptz,
    trash_at timestamptz,
    moved_at timestamptz
  )`,
  // The proof a creation from Drive gives its pointer, used up when the pointer lands in a shared drive
  "ALTER TABLE twake_gestures ADD COLUMN IF NOT EXISTS creation_proof varchar",
  // A source of members (a shared drive, a group of an organization) is two team groups of Grist: its members who
  // write, and those who only read. Each member keeps the date of the last change about her, so that an older one
  // changes nothing
  `CREATE TABLE IF NOT EXISTS twake_sources (
    source_kind varchar NOT NULL,
    source_id varchar NOT NULL,
    team_write integer NOT NULL,
    team_read integer NOT NULL,
    members_as_of timestamptz,
    PRIMARY KEY (source_kind, source_id)
  )`,
  `CREATE TABLE IF NOT EXISTS twake_source_members (
    source_kind varchar NOT NULL,
    source_id varchar NOT NULL,
    email varchar NOT NULL,
    read_only boolean NOT NULL DEFAULT false,
    removed boolean NOT NULL DEFAULT false,
    at timestamptz NOT NULL,
    PRIMARY KEY (source_kind, source_id, email)
  )`,
  // A member of a shared drive is named by her instance first: its e-mail is empty when she was invited by her
  // instance alone, and the instance is empty in the rows written before
  "ALTER TABLE twake_source_members ADD COLUMN IF NOT EXISTS workplace_fqdn varchar NOT NULL DEFAULT ''",
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.key_column_usage WHERE table_schema = current_schema()
      AND constraint_name = 'twake_source_members_pkey' AND column_name = 'workplace_fqdn') THEN
      ALTER TABLE twake_source_members DROP CONSTRAINT twake_source_members_pkey,
        ADD CONSTRAINT twake_source_members_pkey PRIMARY KEY (source_kind, source_id, email, workplace_fqdn);
    END IF;
  END $$`,
  // The copy a pointer copied in Drive stands for, made once per key (instance:fileId of the copied file)
  `CREATE TABLE IF NOT EXISTS twake_copies (
    copy_key varchar PRIMARY KEY,
    doc_id varchar NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  // A grant: the teams of a source posed in the roles of a document
  `CREATE TABLE IF NOT EXISTS twake_grants (
    id uuid PRIMARY KEY,
    doc_id varchar NOT NULL,
    source_kind varchar NOT NULL,
    source_id varchar NOT NULL,
    organization_id varchar,
    external_id varchar,
    owner_instance varchar,
    name varchar,
    role varchar NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (doc_id, source_kind, source_id)
  )`,
  // The members of the source a grant was last reported with, and the date of the list or of the event that did
  "ALTER TABLE twake_grants ADD COLUMN IF NOT EXISTS reported_members varchar",
  "ALTER TABLE twake_grants ADD COLUMN IF NOT EXISTS reported_at timestamptz",
  // The team site of an organization of the Workplace, by the id of the organization; marked when it is deleted
  `CREATE TABLE IF NOT EXISTS twake_sites (
    organization_id varchar PRIMARY KEY,
    org_id integer NOT NULL UNIQUE,
    deleted_at timestamptz
  )`,
  // The date of the last change about a person in a site, so that an older one changes nothing
  `CREATE TABLE IF NOT EXISTS twake_site_members (
    organization_id varchar NOT NULL,
    email varchar NOT NULL,
    at timestamptz NOT NULL,
    PRIMARY KEY (organization_id, email)
  )`,
  // The workspace of a shared drive, by the id of its sharing; its state stays once the drive is removed or destroyed,
  // so that an event delivered late does not make it again
  `CREATE TABLE IF NOT EXISTS twake_drives (
    sharing_id varchar PRIMARY KEY,
    workspace_id integer,
    owner_instance varchar,
    root_id varchar,
    state varchar NOT NULL,
    at timestamptz NOT NULL
  )`,
  // The owner of the drive, who keeps its workspace once she stops sharing it
  "ALTER TABLE twake_drives ADD COLUMN IF NOT EXISTS owner_email varchar",
  // Set on the grant of a document created from a drive that could not go to its workspace yet
  "ALTER TABLE twake_grants ADD COLUMN IF NOT EXISTS move_pending_at timestamptz",
  // The earliest date of the states of a drive with a workspace: unlike `at`, it stands for the age of the drive
  "ALTER TABLE twake_drives ADD COLUMN IF NOT EXISTS made_at timestamptz",
  // A drive of an organization, which no person owns. NULL on a removal left before any workspace
  "ALTER TABLE twake_drives ADD COLUMN IF NOT EXISTS of_organization boolean",
  // The documents of an ended organization drive whose forms are still to unpublish, by the drive whose event does it
  `CREATE TABLE IF NOT EXISTS twake_forms_to_close (
    sharing_id varchar NOT NULL,
    doc_id varchar NOT NULL,
    PRIMARY KEY (sharing_id, doc_id)
  )`,
  // The e-mails a person left, each with the one she took and when: a member list that still names a former e-mail
  // is read at the current one
  `CREATE TABLE IF NOT EXISTS twake_email_changes (
    previous_email varchar PRIMARY KEY,
    email varchar NOT NULL,
    at timestamptz NOT NULL
  )`,
];

// Serialises the changes of e-mail against the member writes that read them
export const lockEmailChanges = (m: EntityManager, shared = false) =>
  m.query(`SELECT pg_advisory_xact_lock${shared ? "_shared" : ""}(hashtext('twake_email_changes'))`);

/** The current e-mail of each given one, following the changes; a chain that loops stops where it started. */
export async function currentEmails(m: EntityManager, emails: string[]): Promise<Map<string, string>> {
  const current = new Map(emails.map((e) => [e, e]));
  const seen = new Set(emails);
  let pending = [...seen].filter(Boolean);
  while (pending.length) {
    const rows: { previous_email: string, email: string }[] = await m.query(
      `SELECT previous_email, email FROM twake_email_changes WHERE previous_email = ANY($1)`, [pending]);
    const next = new Map(rows.map((r) => [r.previous_email, r.email]));
    for (const [from, to] of current) { if (next.has(to)) { current.set(from, next.get(to)!); } }
    pending = [...new Set(rows.map((r) => r.email))].filter((e) => !seen.has(e));
    pending.forEach((e) => seen.add(e));
  }
  return current;
}

/**
 * Records that `previous` became `email` at `at`; false when a change of `previous` as recent is known, or when a
 * newer change already led from `email` back to `previous`. A change back to an e-mail makes it current again.
 */
export async function recordEmailChange(m: EntityManager, previous: string, email: string, at: Date) {
  const known = (await m.query(`SELECT at FROM twake_email_changes WHERE previous_email = $1`, [previous]))[0];
  if (known && new Date(known.at).getTime() >= at.getTime()) { return false; }
  let cursor = email, latest = 0;
  const seen = new Set<string>();
  while (!seen.has(cursor)) {
    seen.add(cursor);
    const step = (await m.query(`SELECT email, at FROM twake_email_changes WHERE previous_email = $1`, [cursor]))[0];
    if (!step) { break; }
    latest = Math.max(latest, new Date(step.at).getTime());
    if (step.email === previous) {
      if (latest >= at.getTime()) { return false; }
      break;
    }
    cursor = step.email;
  }
  await m.query(`INSERT INTO twake_email_changes (previous_email, email, at) VALUES ($1, $2, $3)
    ON CONFLICT (previous_email) DO UPDATE SET email = EXCLUDED.email, at = EXCLUDED.at`, [previous, email, at]);
  await m.query(`DELETE FROM twake_email_changes WHERE previous_email = $1 AND at < $2`, [email, at]);
  return true;
}

/** How far ahead of the clock of Grist a date of the side service may be */
const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * A date given by the side service, for the guards against events delivered late. A date in the future is refused:
 * kept, it would make every later change look older.
 */
export function asOfParam(value: unknown): Date {
  const at = typeof value === "string" ? new Date(value) : null;
  if (!at || isNaN(at.getTime())) { throw new ApiError("as_of is required", 400); }
  if (at.getTime() > Date.now() + CLOCK_SKEW_MS) { throw new ApiError("as_of is in the future", 400); }
  return at;
}

export async function ensureTables(db: HomeDBManager) {
  if (db.connection.options.type !== "postgres") {
    throw new Error("twake: the extension needs the home database on Postgres");
  }
  for (const sql of TABLES) { await db.connection.query(sql); }
}

export type GestureField = "title_at" | "trash_at" | "moved_at";

/**
 * The lock of a document, held until the transaction ends: what moves it in or out of the workspace of a drive takes
 * it, then reads its grants.
 * shortcut: a holder takes a second connection of the pool, so the callers at once must stay under its size (10 by
 * default: replicas of the side service times their prefetch); the timeout only bounds those waiting for the lock.
 */
export async function lockDocument(manager: EntityManager, docId: string) {
  await manager.query("SET LOCAL lock_timeout = '10s'");
  await manager.query("INSERT INTO twake_gestures (doc_id) VALUES ($1) ON CONFLICT (doc_id) DO NOTHING", [docId]);
  await manager.query("SELECT 1 FROM twake_gestures WHERE doc_id = $1 FOR UPDATE", [docId]);
}

/**
 * Locks the dates of a document and tells if a gesture dated `asOf` is not
 * older than the last one applied to the same field. Within the transaction
 * of the gesture: the date is kept by `keepDate`, in the same one. `newer`
 * also refuses the date of that last one.
 */
export async function isNotStale(
  manager: EntityManager, docId: string, field: GestureField, asOf: Date, { newer = false } = {},
) {
  await lockDocument(manager, docId);
  const rows = await manager.query(`SELECT ${field} AS at FROM twake_gestures WHERE doc_id = $1`, [docId]);
  const last: Date | null = rows[0]?.at ?? null;
  return !last || asOf.getTime() - new Date(last).getTime() >= (newer ? 1 : 0);
}

/**
 * A change made in Grist itself dates its field too, so that an older gesture
 * from Drive, delivered late, does not undo it.
 */
export async function stampDate(db: HomeDBManager, docId: string, field: GestureField, at: Date) {
  await db.connection.query(
    `INSERT INTO twake_gestures (doc_id, ${field}) VALUES ($1, $2)
      ON CONFLICT (doc_id) DO UPDATE SET ${field} = GREATEST(twake_gestures.${field}, EXCLUDED.${field})`, [docId, at]);
}

export async function keepDate(manager: EntityManager, docId: string, field: GestureField, at: Date) {
  await manager.query(`UPDATE twake_gestures SET ${field} = $2 WHERE doc_id = $1`, [docId, at]);
}

/**
 * An owner of the document, whose rights read everything about it: a direct owner, else the owner of its personal
 * site, else a direct owner of its workspace (a team site has no owner of its own).
 */
export async function ownerIdOf(db: HomeDBManager, docId: string): Promise<number | null> {
  const rows: { user_id: number }[] = await db.connection.query(
    `SELECT user_id FROM (
       SELECT gu.user_id, 0 AS rank FROM acl_rules a JOIN groups g ON g.id = a.group_id
         JOIN group_users gu ON gu.group_id = g.id WHERE a.doc_id = $1 AND g.name = 'owners'
       UNION ALL
       SELECT o.owner_id, 1 FROM docs d JOIN workspaces w ON w.id = d.workspace_id JOIN orgs o ON o.id = w.org_id
         WHERE d.id = $1 AND o.owner_id IS NOT NULL
       UNION ALL
       SELECT gu.user_id, 2 FROM docs d JOIN acl_rules a ON a.workspace_id = d.workspace_id
         JOIN groups g ON g.id = a.group_id JOIN group_users gu ON gu.group_id = g.id
         WHERE d.id = $1 AND g.name = 'owners'
     ) owners ORDER BY rank, user_id LIMIT 1`, [docId]);
  return rows[0]?.user_id ?? null;
}

// The options of the user u, to query in SQL. Postgres reads no field of a json value holding an escape it cannot
// turn into text: those read as U+FFFD. An escaped valid surrogate pair reads as U+FFFD too; JSON.stringify never
// writes one
export const OPTIONS =
  "regexp_replace(u.options::text, '\\\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})', '\\\\ufffd', 'g')::jsonb";

/** The ids, sub, instance and e-mail of people of Grist, by id. */
export async function peopleByIds(db: HomeDBManager, ids: number[]) {
  if (!ids.length) { return new Map<number, Person>(); }
  const rows: { id: number, email: string, options: any }[] = await db.connection.query(
    `SELECT u.id, l.email, u.options FROM users u JOIN logins l ON l.user_id = u.id WHERE u.id = ANY($1)`, [ids]);
  return new Map(rows.map((r) => [r.id, personOf(r.email, r.options)]));
}

/** The id of a person of Grist from her sub, else her e-mail. */
export async function userIdOf(db: HomeDBManager, key: string): Promise<number | null> {
  const rows: { id: number }[] = await db.connection.query(
    `SELECT u.id FROM users u JOIN logins l ON l.user_id = u.id
      WHERE (${OPTIONS} -> 'ssoExtraInfo' ->> 'sub') = $1 OR l.email = lower($1)
      ORDER BY ((${OPTIONS} -> 'ssoExtraInfo' ->> 'sub') = $1) DESC NULLS LAST LIMIT 1`, [key]);
  return rows[0]?.id ?? null;
}

/**
 * The author of a gesture made in Drive: the person of that instance, and with
 * that e-mail when one is given. An e-mail alone never names her: the instance
 * is the key, the e-mail only confirms it.
 */
export async function authorIdOf(db: HomeDBManager, instance: string, told?: string): Promise<number | null> {
  // The event may name an e-mail she left
  const email = told ? (await currentEmails(db.connection.manager, [told.toLowerCase()])).get(told.toLowerCase()) : null;
  const rows: { id: number }[] = await db.connection.query(
    `SELECT u.id FROM users u JOIN logins l ON l.user_id = u.id
      WHERE lower(${OPTIONS} -> 'ssoExtraInfo' ->> 'workplaceFqdn') = lower($1)
        AND ($2::text IS NULL OR l.email = lower($2))`, [bareInstance(instance), email ?? null]);
  return rows.length === 1 ? rows[0].id : null;
}

/**
 * Where a document a person makes from Drive goes: the Home workspace of her personal site, in B2C as in B2B. A
 * document reaches the people of a shared drive through its grant, wherever it is.
 */
export async function documentHomeOf(db: HomeDBManager, userId: number): Promise<number> {
  const user = await db.getUser(userId);
  const email = user?.loginEmail;
  if (!user || !email) { throw new ApiError("no such person", 403); }
  const personal = (await db.getUserByLogin(email)).personalOrg;
  if (!personal) { throw new ApiError("no personal site", 403); }
  const home = homeWorkspace(db.unwrapQueryResult(await db.getOrgWorkspaces({ userId }, personal.id)));
  if (!home) { throw new ApiError("no workspace in the personal site", 403); }
  return home.id;
}

/** The workspace Grist makes with a personal site, by its name; renamed, the first one made */
export function homeWorkspace<W extends { id: number; name: string; removedAt?: Date | null }>(workspaces: W[]) {
  const live = workspaces.filter((ws) => !ws.removedAt);
  return live.find((ws) => ws.name === "Home") ?? live.sort((a, b) => a.id - b.id)[0];
}

export async function keepCreationProof(db: HomeDBManager, docId: string, proof: string) {
  await db.connection.query(
    `INSERT INTO twake_gestures (doc_id, creation_proof) VALUES ($1, $2)
      ON CONFLICT (doc_id) DO UPDATE SET creation_proof = EXCLUDED.creation_proof`, [docId, proof]);
}

/** Uses the creation proof of a document up: true when it was this one. */
export async function useCreationProof(manager: EntityManager, docId: string, proof: string): Promise<boolean> {
  const result = await manager.query(
    `UPDATE twake_gestures SET creation_proof = NULL WHERE doc_id = $1 AND creation_proof = $2 RETURNING doc_id`,
    [docId, proof]);
  // On Postgres, TypeORM gives an UPDATE as [rows, count]
  const rows = Array.isArray(result[0]) ? result[0] : result;
  return rows.length > 0;
}

/** True when the copy made with this key is this document: the key stays good for it. */
export async function isCopyKeyOf(manager: EntityManager, docId: string, key: string): Promise<boolean> {
  const rows = await manager.query(`SELECT 1 FROM twake_copies WHERE copy_key = $1 AND doc_id = $2`, [key, docId]);
  return rows.length > 0;
}

/** Every person of Grist the Workplace knows: those with a sub. */
export async function allPeople(db: HomeDBManager): Promise<Person[]> {
  const rows: { email: string, options: any }[] = await db.connection.query(
    `SELECT l.email, u.options FROM users u JOIN logins l ON l.user_id = u.id
      WHERE (${OPTIONS} -> 'ssoExtraInfo' ->> 'sub') IS NOT NULL ORDER BY u.id`);
  return rows.map((r) => personOf(r.email, r.options));
}

export interface Person {
  sub: string | null;
  email: string;
  workplace_fqdn: string | null;
}

function personOf(email: string, options: any): Person {
  const extra = (typeof options === "string" ? JSON.parse(options) : options)?.ssoExtraInfo ?? {};
  return {
    sub: typeof extra.sub === "string" ? extra.sub : null,
    email,
    workplace_fqdn: typeof extra.workplaceFqdn === "string" ? extra.workplaceFqdn : null,
  };
}
