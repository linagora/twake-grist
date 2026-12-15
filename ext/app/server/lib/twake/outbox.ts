import { promises as fs } from "fs";

/**
 * The events not sent yet, kept in a file so that a broker down or a restart loses none: an event goes out at once
 * when nothing waits before it, else after the ones that wait, in order. The file is read back at start.
 *
 * shortcut: one file per process; replicas on a shared volume need a file each, and the file of a replica gone for
 * good is not sent. Upgrade to a table of the home database then.
 */
export interface Outbox<T> {
  send(item: T): Promise<void>;
  /** Waits for the items kept so far to be sent, or for the next failure */
  flush(): Promise<void>;
  pending(): number;
  close(): void;
}

export function createOutbox<T>(options: {
  file: string;
  deliver: (item: T) => Promise<void>;
  retryMs?: number;
  onError?: (err: Error) => void;
}): Outbox<T> {
  const retryMs = options.retryMs ?? 30_000;
  let queue: T[] = [];
  let loaded: Promise<void> | null = null;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let closed = false;

  const load = () => loaded ??= fs.readFile(options.file, "utf8").then((text) => {
    queue = [...text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as T), ...queue];
  }).catch((err) => {
    if (err.code !== "ENOENT") { throw err; }
  });

  const write = async () => {
    if (queue.length === 0) {
      await fs.rm(options.file, { force: true });
      return;
    }
    const tmp = `${options.file}.tmp`;
    await fs.writeFile(tmp, queue.map((item) => JSON.stringify(item)).join("\n") + "\n");
    await fs.rename(tmp, options.file);
  };
  // One write at a time: each writes the whole queue as it is then
  let saving: Promise<void> = Promise.resolve();
  const save = () => saving = saving.catch(() => {}).then(write);

  const later = () => {
    if (closed || timer) { return; }
    timer = setTimeout(() => { timer = null; void run(); }, retryMs);
    timer.unref();
  };

  const run = (): Promise<void> => running ??= (async () => {
    try {
      await load();
      while (queue.length > 0) {
        await options.deliver(queue[0]);
        queue.shift();
        await save();
      }
    } catch (err) {
      options.onError?.(err as Error);
      later();
    } finally {
      running = null;
    }
  })();

  void load().then(() => { if (queue.length > 0) { void run(); } }).catch((err) => options.onError?.(err));

  return {
    async send(item) {
      await load();
      if (queue.length === 0 && !running) {
        try {
          await options.deliver(item);
          return;
        } catch (err) {
          options.onError?.(err as Error);
        }
      }
      queue.push(item);
      await save();
      later();
    },
    flush: () => run(),
    pending: () => queue.length,
    close() {
      closed = true;
      if (timer) { clearTimeout(timer); }
    },
  };
}
