/** Runs no more than `max` tasks at once; the others wait their turn, in the order they came */
export function limiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < max) { running++; } else { await new Promise<void>((go) => waiting.push(go)); }
    try {
      return await task();
    } finally {
      // The turn goes to the next one waiting, or back to the pool
      const next = waiting.shift();
      if (next) { next(); } else { running--; }
    }
  };
}
