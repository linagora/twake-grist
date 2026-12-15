import { AuditEventAction } from "app/server/lib/AuditEvent";
import { AuditEventProperties, IAuditLogger } from "app/server/lib/IAuditLogger";
import log from "app/server/lib/log";
import { RequestOrSession } from "app/server/lib/sessionUtils";
import { eventOfAudit } from "app/server/lib/twake/events";
import { Publisher } from "app/server/lib/twake/publisher";

import { randomUUID } from "crypto";

/** Who did it, as far as the request tells: an e-mail, or nobody. */
function actorEmailOf(requestOrSession: RequestOrSession): string | null {
  const r = requestOrSession as any;
  const email = r?.user?.loginEmail ?? r?.fullUser?.email ?? r?.req?.user?.loginEmail ?? r?.fullUser?.()?.email;
  return typeof email === "string" ? email : null;
}

/**
 * Grist calls its audit logger after each change of a document. This one
 * passes the changes Drive shows to RabbitMQ. It is not in the transaction of
 * the change: a publish that fails is logged, and the night pass of the side
 * service brings Drive back in step.
 */
export function createTwakeAuditLogger(publisher: Publisher): IAuditLogger {
  const send = async <Action extends AuditEventAction>(
    requestOrSession: RequestOrSession, properties: AuditEventProperties<Action>,
  ) => {
    const event = eventOfAudit(properties.action, properties.details, actorEmailOf(requestOrSession),
      { id: randomUUID(), now: new Date() });
    if (event) { await publisher.publish(event); }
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
