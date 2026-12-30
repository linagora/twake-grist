/**
 * What an event about a shared drive does to its workspace, given what Grist knows of the drive. A drive that stops
 * being active never comes back in the stack. Revoked, its root stays with its owner: the workspace stays hers, the
 * members lose it. Removed, its root is in the trash of Drive: the workspace goes to the trash of Grist, and comes back
 * out, still the owner's alone, when the root comes back, newer than the removal. Destroyed is final: an event delivered
 * after it, whatever its date, changes nothing. Two states of a live drive compare their dates, for its name. A newer
 * return of its root says a live drive stopped, its removal still to come: it is revoked.
 */

export type DriveState = "live" | "revoked" | "removed" | "destroyed";

export interface DriveEvent {
  kind: "ensure" | "rename" | "revoke" | "remove" | "destroy" | "restore";
  at: Date;
}

export type DriveAction = "make" | "rename" | "keep" | "trash" | "delete" | "restore" | "touch";

/**
 * The direct accesses of a document to take off when people leave the workspace of its drive: Grist gives the creator
 * of a document an access of its own, which leaving the workspace does not take away. `leaving` null is everyone but
 * the kept ones. Null when nobody to take off has one.
 */
export function accessRemoval(users: { id: number, email: string, access: string | null }[],
  keep: { ids: number[], email: string | null }, leaving: string[] | null): Record<string, null> | null {
  const gone = users.filter((u) => u.access && !keep.ids.includes(u.id) &&
    u.email.toLowerCase() !== keep.email?.toLowerCase() &&
    (!leaving || leaving.includes(u.email.toLowerCase())));
  return gone.length ? Object.fromEntries(gone.map((u) => [u.email, null])) : null;
}

export function driveStep(known: { state: DriveState, at: Date } | null, event: DriveEvent):
  { state: DriveState, action: DriveAction | null } {
  if (known?.state === "destroyed") { return { state: "destroyed", action: null }; }
  const newer = known !== null && event.at.getTime() > known.at.getTime();
  const same = { state: known?.state ?? "live", action: null };
  switch (event.kind) {
    case "destroy":
      return { state: "destroyed", action: known ? "delete" : null };
    case "restore":
      if (known?.state === "removed" && newer) { return { state: "revoked", action: "restore" }; }
      if (known?.state === "live" && newer) { return { state: "revoked", action: "keep" }; }
      // Delivered before the removal it follows: its date keeps that older removal from trashing the workspace
      if (known && newer) { return { state: known.state, action: "touch" }; }
      return same;
    case "remove":
      if (!known) { return { state: "removed", action: null }; }
      if (known.state === "removed" || !newer) { return same; }
      return { state: "removed", action: "trash" };
    case "revoke":
      if (!known) { return { state: "revoked", action: null }; }
      if (known.state !== "live" || !newer) { return same; }
      return { state: "revoked", action: "keep" };
    case "rename":
      return known?.state === "live" && newer ? { state: "live", action: "rename" } : same;
    case "ensure":
      if (!known) { return { state: "live", action: "make" }; }
      return known.state === "live" && newer ? { state: "live", action: "rename" } : same;
  }
}
