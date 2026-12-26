import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The imports of Grist the module makes: nothing of them runs here
const stub = "data:text/javascript,export const ApiError = 0, HomeDBManager = 0, EntityManager = 0, Person = 0, peopleByIds = 0,"
  + " ownerIdOf = 0, accessRemoval = 0, installationAccount = 0, authorIdOf = 0;";
registerHooks({
  resolve: (specifier, context, next) => specifier.startsWith("app/") || specifier === "typeorm" ?
    { url: stub, shortCircuit: true } : next(specifier, context),
});
const { writeMembers } = await import("../../ext/app/server/lib/twake/grants.ts");

/** The rows of the members of one source, behind the queries of a write */
function source() {
  const rows = new Map<string, { removed: boolean, at: Date }>();
  let asOf: Date | null = null;
  const query = async (sql: string, p: any[]) => {
    if (sql.startsWith("SELECT team_write")) { return [{ team_write: 1, team_read: 2 }]; }
    if (sql.startsWith("SELECT members_as_of")) { return [{ members_as_of: asOf }]; }
    if (sql.startsWith("INSERT INTO twake_source_members")) { rows.set(p[2], { removed: false, at: p[4] }); }
    if (sql.startsWith("UPDATE twake_source_members SET removed")) {
      const gone = [...rows].filter(([email, r]) => !r.removed && r.at < p[2] && !p[3].includes(email));
      for (const [, r] of gone) { Object.assign(r, { removed: true, at: p[2] }); }
      // As TypeORM gives an UPDATE on Postgres
      return [gone.map(([email]) => ({ email })), gone.length];
    }
    if (sql.startsWith("SELECT email FROM")) {
      return [...rows].filter(([, r]) => r.removed && r.at.getTime() === p[2].getTime()).map(([email]) => ({ email }));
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
