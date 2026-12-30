import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The imports of Grist the module makes: only safeJsonParse and the log run here
const stub = "data:text/javascript,export default { warn() {} }; export const ApiError = 0, UserAction = 0,"
  + " HomeDBManager = 0, makeExceptionalDocSession = () => ({}), expressWrap = 0, GristServer = 0, DriveState = 0,"
  + " driveStep = 0, bareInstance = 0, Placement = 0, actorOf = 0, attachDriveTeams = 0, driveOwnerEmail = 0,"
  + " grantsOf = 0, relinkGrants = 0, removeDocAccesses = 0, siteOwnerOf = 0, installationAccount = 0, siteOf = 0,"
  + " asOfParam = 0, documentHomeOf = 0, inTransaction = 0, keepCreationProof = 0, lockDocument = 0, ownerIdOf = 0,"
  + " EntityManager = 0;"
  + " export function safeJsonParse(json, otherwise) { try { return JSON.parse(json); } catch (e) { return otherwise; } }";
registerHooks({
  resolve: (specifier, context, next) => specifier.startsWith("app/") || ["typeorm", "express"].includes(specifier) ?
    { url: stub, shortCircuit: true } : next(specifier, context),
});
const { closeForms } = await import("../../ext/app/server/lib/twake/drives.ts");

test("the forms of an ended drive are unpublished document by document, what fails is left for the replay", async () => {
  // d3 was deleted since its end
  const due = new Set(["d1", "d2", "d3"]);
  const query = async (sql: string, p: string[]) => {
    if (sql.startsWith("SELECT f.doc_id")) { return [...due].map((id) => ({ doc_id: id, present: id !== "d3" })); }
    if (sql.startsWith("DELETE FROM twake_forms_to_close")) { due.delete(p[1]); }
    return [];
  };
  const meta = {
    _grist_Views_section: ["TableData", "_grist_Views_section", [1, 2, 3],
      { shareOptions: ['{"publish": true, "form": true}', "", "{not json"] }],
    _grist_Shares: ["TableData", "_grist_Shares", [7], { options: ['{"publish": true}'] }],
  };
  const opened: string[] = [];
  const applied: unknown[] = [];
  let broken = true;
  const fetchDoc = async (_session: unknown, docId: string) => {
    opened.push(docId);
    if (docId === "d1" && broken) { throw new Error("cannot open"); }
    return { fetchMetaTables: async () => meta, applyUserActions: async (_s: unknown, actions: unknown) => {
      applied.push(actions);
    } };
  };
  const server = { getHomeDBManager: () => ({ connection: { query } }), getDocManager: () => ({ fetchDoc }) } as any;

  assert.equal(await closeForms(server, "drive"), false);
  assert.deepEqual([...due], ["d1"]);
  broken = false;
  assert.equal(await closeForms(server, "drive"), true);
  assert.deepEqual([opened, [...due]], [["d1", "d2", "d1"], []]);
  const unpublish = [["UpdateRecord", "_grist_Views_section", 1, { shareOptions: '{"publish":false,"form":true}' }],
    ["UpdateRecord", "_grist_Shares", 7, { options: '{"publish":false}' }]];
  assert.deepEqual(applied, [unpublish, unpublish]);
});
