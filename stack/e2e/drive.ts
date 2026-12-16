/** Drive of an instance of the stack, through scripts/cozy-api.sh (a token minted by the admin API). */
import { execFileSync } from "node:child_process";

const STACK = new URL("..", import.meta.url).pathname;
export { INSTANCE } from "../../test/stack/helpers.ts";

export function cozy(uid: string, method: string, path: string, body?: unknown): any {
  const out = execFileSync(`${STACK}scripts/cozy-api.sh`, [uid, method, path, ...(body ? [JSON.stringify(body)] : [])],
    { cwd: STACK, encoding: "utf8" });
  return out ? JSON.parse(out) : null;
}

export interface Pointer { id: string; name: string; dirId: string; role: string; trashed: boolean; externalId: string }

/** Every Grist pointer of an instance, wherever it is, trash included. */
export function pointers(uid: string): Pointer[] {
  const res = cozy(uid, "POST", "/files/_find", {
    // The index the stack keeps for its pointers
    selector: { "metadata.externalId": { $gt: null }, mime: "application/vnd.twake.grist" },
    use_index: "by-external-id", limit: 1000,
  });
  return (res.data ?? []).map((f: any) => ({
    id: f.id, name: f.attributes.name, dirId: f.attributes.dir_id, trashed: f.attributes.trashed,
    role: f.attributes.metadata?.externalRole, externalId: f.attributes.metadata?.externalId,
  }));
}

export const pointerOf = (uid: string, docId: string) => pointers(uid).find((p) => p.externalId === docId);

/** Waits until `check` holds, up to `ms`. */
export async function eventually<T>(check: () => T | undefined | false, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  let last: T | undefined | false;
  while (Date.now() < end) {
    last = check();
    if (last) { return last; }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`not reached in ${ms} ms (last: ${JSON.stringify(last)})`);
}
