import log from "app/server/lib/log";
import { CloudEvent } from "app/server/lib/twake/events";
import { createOutbox } from "app/server/lib/twake/outbox";

import * as amqp from "amqplib";
import * as path from "path";

export const EXCHANGE = "activity";

export interface Publisher {
  publish(event: CloudEvent): Promise<void>;
  close(): Promise<void>;
}

/**
 * Publishes the events on the activity exchange, routing key = type, with
 * publisher confirms. The connection is opened on first use and opened again
 * after a failure. An event the broker does not take waits in an outbox file
 * (TWAKE_OUTBOX_FILE, by default in GRIST_INST_DIR) and is sent again: the change
 * is already made. Without TWAKE_AMQP_URL, nothing is published.
 */
export function createPublisher(url: string | undefined,
  file = process.env.TWAKE_OUTBOX_FILE ?? path.join(process.env.GRIST_INST_DIR ?? ".", "twake-outbox.jsonl")): Publisher {
  if (!url) {
    log.warn("twake: TWAKE_AMQP_URL is not set, no event is published");
    return { publish: async () => {}, close: async () => {} };
  }
  let channel: Promise<amqp.ConfirmChannel> | null = null;
  let connection: amqp.ChannelModel | null = null;

  const open = async () => {
    const conn = await amqp.connect(url);
    connection = conn;
    const reset = () => { channel = null; connection = null; };
    conn.on("error", (err) => log.warn(`twake: AMQP connection error: ${err.message}`));
    conn.on("close", reset);
    const ch = await conn.createConfirmChannel();
    await ch.assertExchange(EXCHANGE, "topic", { durable: true });
    return ch;
  };

  const deliver = async (event: CloudEvent) => {
    channel ??= open();
    try {
      const ch = await channel;
      const body = Buffer.from(JSON.stringify(event));
      await new Promise<void>((resolve, reject) => {
        ch.publish(EXCHANGE, event.type, body, {
          persistent: true, contentType: "application/cloudevents+json", messageId: event.id,
        }, (err) => err ? reject(err) : resolve());
      });
    } catch (err) {
      channel = null;
      throw err;
    }
  };
  const outbox = createOutbox<CloudEvent>({
    file, deliver, onError: (err) => log.warn(`twake: an event waits in ${file}: ${err.message}`),
  });

  return {
    publish: (event) => outbox.send(event),
    async close() {
      outbox.close();
      const conn = connection;
      channel = null;
      connection = null;
      await conn?.close().catch(() => {});
    },
  };
}
