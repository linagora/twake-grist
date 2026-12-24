/**
 * What an event about a shared drive does to its workspace, given what Grist knows of the drive. A removed drive never
 * comes back in the stack, so its removal and its destruction are final: an event delivered after them, whatever its
 * date, changes nothing. Only the root of a removed drive taken back out of the trash takes its workspace back out,
 * when it is newer than the removal. Two states of a live drive compare their dates, for its name.
 */

export type DriveState = "live" | "removed" | "destroyed";

export interface DriveEvent {
  kind: "ensure" | "remove" | "destroy" | "restore";
  at: Date;
}

export function driveStep(known: { state: DriveState, at: Date } | null, event: DriveEvent):
  { state: DriveState, action: "make" | "rename" | "trash" | "delete" | "restore" | "touch" | null } {
  if (known?.state === "destroyed") { return { state: "destroyed", action: null }; }
  const newer = known !== null && event.at.getTime() > known.at.getTime();
  if (event.kind === "restore") {
    if (known?.state === "removed" && newer) { return { state: "live", action: "restore" }; }
    // Delivered before the removal it follows: its date keeps that older removal from trashing the workspace
    if (known?.state === "live" && newer) { return { state: "live", action: "touch" }; }
    return { state: known?.state ?? "live", action: null };
  }
  if (event.kind === "destroy") { return { state: "destroyed", action: known ? "delete" : null }; }
  if (known?.state === "removed") { return { state: "removed", action: null }; }
  if (event.kind === "remove") {
    if (known && !newer) { return { state: "live", action: null }; }
    return { state: "removed", action: known ? "trash" : null };
  }
  if (!known) { return { state: "live", action: "make" }; }
  return { state: "live", action: event.at.getTime() > known.at.getTime() ? "rename" : null };
}
