import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The imports of Grist the module makes: nothing of them runs here
const stub = "data:text/javascript,export const ApiError = 0, HomeDBManager = 0, EntityManager = 0, Person = 0, peopleByIds = 0,"
  + " ownerIdOf = 0, accessRemoval = 0, installationAccount = 0, authorIdOf = 0, bareInstance = 0, inTransaction = 0,"
  + " OPTIONS = 0, lockEmailChanges = async () => {}, currentEmails = async () => new Map();";
registerHooks({
  resolve: (specifier, context, next) => specifier.startsWith("app/") || specifier === "typeorm" ?
    { url: stub, shortCircuit: true } : next(specifier, context),
});
const { writeMembers } = await import("../../ext/app/server/lib/twake/grants.ts");

/** The rows of the members of one source, behind the queries of a write */
function source() {
  type Row = { email: string, workplace_fqdn: string, read_only: boolean, removed: boolean, at: Date };
  const rows = new Map<string, Row>();
  const put = (email: string, workplace_fqdn: string, read_only: boolean, removed: boolean, at: Date) =>
    rows.set(`${email}\n${workplace_fqdn}`, { email, workplace_fqdn, read_only, removed, at });
  let asOf: Date | null = null;
  const query = async (sql: string, p: any[]) => {
    if (sql.startsWith("SELECT team_write")) { return [{ team_write: 1, team_read: 2 }]; }
    if (sql.startsWith("SELECT members_as_of")) { return [{ members_as_of: asOf }]; }
    if (sql.startsWith("SELECT email, workplace_fqdn")) { return [...rows.values()].map((r) => ({ ...r })); }
    if (sql.startsWith("SELECT * FROM twake_source_members")) { return [...rows.values()].filter((r) => !r.removed); }
    if (sql.startsWith("INSERT INTO twake_source_members")) { put(p[2], p[3], p[4], p[5], p[6]); }
    if (sql.startsWith("UPDATE twake_source_members SET email")) {
      rows.delete(`${p[2]}\n${p[3]}`);
      put(p[4], p[5], p[6], p[7], p[8]);
    }
    if (sql.startsWith("UPDATE twake_source_members SET removed")) {
      Object.assign(rows.get(`${p[2]}\n${p[3]}`)!, { removed: true, at: p[4] });
    }
    if (sql.startsWith("UPDATE twake_sources")) { asOf = p[2]; }
    return [];
  };
  const db = { getUserByLoginWithRetry: async () => ({ id: 1 }) };
  return (at: string, ...emails: string[]) =>
    writeMembers(db as any, { query } as any, "shared_drive", "d", emails.map((email) => ({ email })), new Date(at));
}

test("a list delivered again names the members it removed, and removes nobody anew", async () => {
  const write = source();
  await write("2026-12-10T12:00:00Z", "frank@example.com", "gina@example.com");
  const first = await write("2026-12-10T13:00:00Z", "frank@example.com");
  assert.deepEqual([first!.removed, first!.newlyGone], [["gina@example.com"], ["gina@example.com"]]);
  const again = await write("2026-12-10T13:00:00Z", "frank@example.com");
  assert.deepEqual([again!.removed, again!.newlyGone], [["gina@example.com"], []]);
});
