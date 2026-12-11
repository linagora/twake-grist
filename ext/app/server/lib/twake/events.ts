/**
 * The events of Grist that the side service listens to, as CloudEvents on the
 * activity exchange, in the shapes the app twake of Docs gives them: the side
 * service reads both alike. An event is a trigger; the side service reads the
 * rest from Grist.
 */

export const EVENT_TYPES = {
  documentCreated: "com.twake.grist.document.created.v1",
  documentUpdated: "com.twake.grist.document.updated.v1",
  documentTrashed: "com.twake.grist.document.trashed.v1",
  documentRestored: "com.twake.grist.document.restored.v1",
  documentDeleted: "com.twake.grist.document.deleted.v1",
  accessUpdated: "com.twake.grist.access.updated.v1",
  accessDeleted: "com.twake.grist.access.deleted.v1",
  grantCreated: "com.twake.grist.grant.created.v1",
  grantUpdated: "com.twake.grist.grant.updated.v1",
  grantDeleted: "com.twake.grist.grant.deleted.v1",
} as const;

export type EventType = typeof EVENT_TYPES[keyof typeof EVENT_TYPES];

/** The audit actions on a document that change what Drive shows, and the event each one gives. */
const FROM_AUDIT: Record<string, EventType> = {
  "document.create": EVENT_TYPES.documentCreated,
  "document.duplicate": EVENT_TYPES.documentCreated,
  "document.rename": EVENT_TYPES.documentUpdated,
  "document.move_to_trash": EVENT_TYPES.documentTrashed,
  "document.restore_from_trash": EVENT_TYPES.documentRestored,
  "document.delete": EVENT_TYPES.documentDeleted,
};

export interface Placement {
  instance: string;
  dir_id: string;
  proof?: string;
}

export interface DocumentData {
  id: string;
  title?: string;
  /** The sub of who made it */
  creator?: string;
  /** A document created from Drive: the folder where its pointer goes */
  placement?: Placement;
}

export interface AccessData {
  document_id: string;
  sub: string | null;
  email: string | null;
  workplace_fqdn: string | null;
}

export interface CloudEvent {
  specversion: "1.0";
  id: string;
  source: string;
  type: EventType;
  time: string;
  twakeactor?: string;
  data: DocumentData | AccessData;
}

export const SOURCE = "grist";

export function makeEvent(
  type: EventType,
  data: DocumentData | AccessData,
  options: { id: string; now: Date; actor?: string | null },
): CloudEvent {
  return {
    specversion: "1.0", id: options.id, source: SOURCE, type, time: options.now.toISOString(),
    ...(options.actor ? { twakeactor: options.actor } : {}),
    data,
  };
}

const idOf = (d: any): string | null => {
  const id = d?.document?.id ?? d?.current?.document?.id;
  return typeof id === "string" && id ? id : null;
};

/** The document event an audit entry gives: its type and the document, or null when Drive has nothing to do with it. */
export function documentEventOfAudit(action: string, details: unknown): { type: EventType, data: DocumentData } | null {
  const type = FROM_AUDIT[action];
  if (!type) { return null; }
  // A duplicate names its source and its copy: the copy is the new document
  const d: any = action === "document.duplicate" ? (details as any)?.duplicate : details;
  const id = idOf(d);
  if (!id) { return null; }
  const title = d?.current?.document?.name ?? d?.document?.name;
  return { type, data: { id, ...(typeof title === "string" ? { title } : {}) } };
}

export interface AccessChange {
  documentId: string;
  userId: number;
  /** The role given, null when it is taken back */
  access: string | null;
}

/** The people whose access a change_access entry changed, one by one. */
/** The document whose groups Grist rebuilt: a change of its accesses, whatever changed, or a move to a workspace */
export const changedAccessOf = (action: string, details: unknown): string | null =>
  action === "document.change_access" || action === "document.move" ? idOf(details) : null;

export function accessChangesOfAudit(action: string, details: unknown): AccessChange[] {
  if (action !== "document.change_access") { return []; }
  const d = details as any;
  const documentId = idOf(d);
  const users = d?.access_changes?.users;
  if (!documentId || !Array.isArray(users)) { return []; }
  return users.filter((u: any) => typeof u?.id === "number")
    .map((u: any) => ({ documentId, userId: u.id, access: u.access ?? null }));
}

/** An instance as Grist keeps it in workplaceFqdn: the stack names a member of a drive by the URL of her instance */
export const bareInstance = (instance: string) =>
  instance.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");

/**
 * An instance is a host with an optional port, a folder id has no path or
 * query in it (the root of a Drive is "io.cozy.files.root-dir").
 */

export function parsePlacement(instance: unknown, dirId: unknown): Placement | null {
  if (typeof instance !== "string" || typeof dirId !== "string") { return null; }
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(instance) || !/^[\w.-]{1,100}$/.test(dirId) || dirId.includes("..")) {
    return null;
  }
  return { instance: instance.toLowerCase(), dir_id: dirId };
}
