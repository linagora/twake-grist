/**
 * The events of Grist that the side service listens to, as CloudEvents on the
 * activity exchange. An event is a trigger: it names the document and who did
 * it, and the side service reads the rest from Grist.
 */

export const EVENT_TYPES = {
  documentCreated: "com.twake.grist.document.created.v1",
  documentUpdated: "com.twake.grist.document.updated.v1",
  documentTrashed: "com.twake.grist.document.trashed.v1",
  documentRestored: "com.twake.grist.document.restored.v1",
  documentDeleted: "com.twake.grist.document.deleted.v1",
  accessUpdated: "com.twake.grist.access.updated.v1",
} as const;

export type EventType = typeof EVENT_TYPES[keyof typeof EVENT_TYPES];

/** The audit actions of Grist that change what Drive shows, and the event each one gives. */
const FROM_AUDIT: Record<string, EventType> = {
  "document.create": EVENT_TYPES.documentCreated,
  "document.duplicate": EVENT_TYPES.documentCreated,
  "document.rename": EVENT_TYPES.documentUpdated,
  "document.move_to_trash": EVENT_TYPES.documentTrashed,
  "document.restore_from_trash": EVENT_TYPES.documentRestored,
  "document.delete": EVENT_TYPES.documentDeleted,
  "document.change_access": EVENT_TYPES.accessUpdated,
};

export interface Placement {
  instance: string;
  dir_id: string;
}

export interface EventData {
  document_id: string;
  actor?: { email: string };
  /** A document created from Drive: the folder where its pointer goes */
  placement?: Placement;
}

export interface CloudEvent {
  specversion: "1.0";
  id: string;
  source: string;
  type: EventType;
  time: string;
  data: EventData;
}

export const SOURCE = "grist";

/** The id of the document an audit event is about: it sits in `details.document`, or in `details.current.document`. */
export function documentIdOf(details: unknown): string | null {
  const d = details as any;
  const id = d?.document?.id ?? d?.current?.document?.id;
  return typeof id === "string" && id ? id : null;
}

export function eventTypeOfAudit(action: string): EventType | null {
  return FROM_AUDIT[action] ?? null;
}

export function makeEvent(
  type: EventType,
  data: EventData,
  options: { id: string; now: Date },
): CloudEvent {
  return { specversion: "1.0", id: options.id, source: SOURCE, type, time: options.now.toISOString(), data };
}

/** The event an audit entry of Grist gives, or null when Drive has nothing to do with it. */
export function eventOfAudit(
  action: string,
  details: unknown,
  actorEmail: string | null,
  options: { id: string; now: Date },
): CloudEvent | null {
  const type = eventTypeOfAudit(action);
  // A duplicate names its source and its copy: the copy is the new document
  const id = documentIdOf(action === "document.duplicate" ? (details as any)?.duplicate : details);
  if (!type || !id) { return null; }
  return makeEvent(type, { document_id: id, ...(actorEmail ? { actor: { email: actorEmail } } : {}) }, options);
}

/** An instance is a host with an optional port, a folder id has no path or query in it. */
export function parsePlacement(instance: unknown, dirId: unknown): Placement | null {
  if (typeof instance !== "string" || typeof dirId !== "string") { return null; }
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(instance) || !/^[\w-]{1,100}$/.test(dirId)) { return null; }
  return { instance: instance.toLowerCase(), dir_id: dirId };
}
