/** Reads the events of the stack through the management API of RabbitMQ (RABBIT_API). */
import { env, required } from "./helpers.ts";

const API = required("RABBIT_API");
const auth = { authorization: `Basic ${Buffer.from(`twake:${env.RABBITMQ_PASSWORD}`).toString("base64")}` };

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method, headers: { ...auth, "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  if (!res.ok && res.status !== 404) { throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`); }
  return res.status === 204 || res.status === 201 ? null : res.json().catch(() => null);
}

/** A fresh queue that receives the events of Grist from now on. */
export async function listen(name: string) {
  const q = encodeURIComponent(`test.${name}`);
  await call("DELETE", `/queues/%2F/${q}`);
  await call("PUT", `/queues/%2F/${q}`, { durable: true, auto_delete: false });
  await call("POST", `/bindings/%2F/e/activity/q/${q}`, { routing_key: "com.twake.grist.#" });
  return {
    /** The events received so far, waiting up to `ms` for at least one matching `until` */
    async events(until: (e: any) => boolean = () => true, ms = 5000): Promise<any[]> {
      const seen: any[] = [];
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const got = await call("POST", `/queues/%2F/${q}/get`, { count: 50, ackmode: "ack_requeue_false", encoding: "auto" });
        for (const m of got ?? []) { seen.push(JSON.parse(m.payload)); }
        if (seen.some(until)) { return seen; }
        await new Promise((r) => setTimeout(r, 200));
      }
      return seen;
    },
    close: () => call("DELETE", `/queues/%2F/${q}`),
  };
}
