import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createOutbox } from "../../ext/app/server/lib/twake/outbox.ts";

const broker = () => {
  const sent: number[] = [];
  let up = true;
  return {
    sent,
    set up(value: boolean) { up = value; },
    deliver: async (n: number) => {
      if (!up) { throw new Error("broker down"); }
      sent.push(n);
    },
  };
};

test("an event the broker refuses is kept in the file, and those after it wait behind it, in order", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "outbox-")), "events.jsonl");
  const b = broker();
  const outbox = createOutbox({ file, deliver: b.deliver, retryMs: 60_000 });
  await outbox.send(1);
  b.up = false;
  await outbox.send(2);
  b.up = true;
  await outbox.send(3);
  assert.deepEqual(b.sent, [1]);
  assert.equal(await readFile(file, "utf8"), "2\n3\n");
  await outbox.flush();
  assert.deepEqual(b.sent, [1, 2, 3]);
  assert.equal(outbox.pending(), 0);
  await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });
  outbox.close();
});

test("the events left by a process that stopped are sent by the next one", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "outbox-")), "events.jsonl");
  const down = broker();
  down.up = false;
  const first = createOutbox({ file, deliver: down.deliver, retryMs: 60_000 });
  await first.send(1);
  await first.send(2);
  first.close();

  const b = broker();
  const next = createOutbox({ file, deliver: b.deliver, retryMs: 60_000 });
  await next.send(3);
  await next.flush();
  assert.deepEqual(b.sent, [1, 2, 3]);
  next.close();
});
