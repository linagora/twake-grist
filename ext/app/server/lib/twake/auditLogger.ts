import { HomeDBManager } from "app/gen-server/lib/homedb/HomeDBManager";
import { AuditEventAction } from "app/server/lib/AuditEvent";
import { AuditEventProperties, IAuditLogger } from "app/server/lib/IAuditLogger";
import log from "app/server/lib/log";
import { RequestOrSession } from "app/server/lib/sessionUtils";
import { drivePlacementOf } from "app/server/lib/twake/drives";
import {
  accessChangesOfAudit, changedAccessOf, CloudEvent, documentEventOfAudit, EVENT_TYPES, makeEvent,
} from "app/server/lib/twake/events";
import { relinkGrants } from "app/server/lib/twake/grants";
import { Publisher } from "app/server/lib/twake/publisher";
import { GestureField, peopleByIds, stampDate } from "app/server/lib/twake/store";

import { randomUUID } from "crypto";

/** The changes made in Grist that date the field a gesture from Drive is checked against */
const DATED: Partial<Record<string, GestureField>> = {
  [EVENT_TYPES.documentUpdated]: "title_at",
  [EVENT_TYPES.documentTrashed]: "trash_at",
  [EVENT_TYPES.documentRestored]: "trash_at",
};

/** The sub of who did it, as the request tells: the user of a request, or of the session of a document. */
function actorSubOf(requestOrSession: RequestOrSession): string | null {
  const r = requestOrSession as any;
  const user = r?.user ?? r?.req?.user;
  const sub = user?.options?.ssoExtraInfo?.sub;
  return typeof sub === "string" ? sub : null;
}

/**
 * Grist calls its audit logger after each change. This one passes the changes
 * Drive shows to RabbitMQ. It is not in the transaction of the change: a
 * publish that fails is logged, and the night pass of the side service brings
 * Drive back in step.
 */
export function createTwakeAuditLogger(db: HomeDBManager, publisher: Publisher): IAuditLogger {
  const eventsOf = async <Action extends AuditEventAction>(
    requestOrSession: RequestOrSession, properties: AuditEventProperties<Action>,
  ): Promise<CloudEvent[]> => {
    const actor = actorSubOf(requestOrSession);
    const at = () => ({ id: randomUUID(), now: new Date(), actor });
    const doc = documentEventOfAudit(properties.action, properties.details);
    const field = doc && DATED[doc.type];
    if (field) { await stampDate(db, doc.data.id, field, new Date()); }
    // Grist deletes the groups of a document deleted for good, not its grants: a drive would keep naming it
    if (doc?.type === EVENT_TYPES.documentDeleted) {
      await db.connection.query(`DELETE FROM twake_grants WHERE doc_id = $1`, [doc.data.id]);
    }
    if (doc) {
      const created = doc.type === EVENT_TYPES.documentCreated;
      // Made in the workspace of a drive: its pointer goes at the root of the drive
      const placement = created ? await drivePlacementOf(db, doc.data.id) : null;
      const data = { ...doc.data, ...(created && actor ? { creator: actor } : {}), ...(placement ? { placement } : {}) };
      return [makeEvent(doc.type, data, at())];
    }
    const relinked = changedAccessOf(properties.action, properties.details);
    if (relinked) { await db.connection.transaction((m) => relinkGrants(m, relinked)); }
    const changes = accessChangesOfAudit(properties.action, properties.details);
    if (!changes.length) { return []; }
    const people = await peopleByIds(db, changes.map((c) => c.userId));
    return changes.flatMap((c) => {
      const person = people.get(c.userId);
      if (!person) { return []; }
      return [makeEvent(c.access ? EVENT_TYPES.accessUpdated : EVENT_TYPES.accessDeleted, {
        document_id: c.documentId, sub: person.sub, email: person.email, workplace_fqdn: person.workplace_fqdn,
      }, at())];
    });
  };
  const send = async <Action extends AuditEventAction>(
    requestOrSession: RequestOrSession, properties: AuditEventProperties<Action>,
  ) => {
    for (const event of await eventsOf(requestOrSession, properties)) { await publisher.publish(event); }
  };
  return {
    logEvent(requestOrSession, properties) {
      send(requestOrSession, properties).catch((err) =>
        log.warn(`twake: event of ${properties.action} not published: ${err.message}`));
    },
    logEventOrThrow: send,
    close: () => publisher.close(),
  };
}
