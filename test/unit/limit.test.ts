import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { limiter } from "../../ext/app/server/lib/twake/limit.ts";

test("no more than the limit run at once, the others in their turn, a failure frees its turn", async () => {
  const inTurn = limiter(3);
  let running = 0;
  let most = 0;
  const order: number[] = [];
  const task = (i: number) => inTurn(async () => {
    most = Math.max(most, ++running);
    await sleep(5);
    running--;
    order.push(i);
    if (i === 1) { throw new Error("refused"); }
    return i;
  });
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => task(i)));
  assert.equal(most, 3);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 9);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(await task(10), 10);
});
