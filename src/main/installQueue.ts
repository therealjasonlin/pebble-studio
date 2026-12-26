/**
 * One shared in-process queue for everything that runs `pebble install`: two
 * concurrent installs contend for the single pypkjs bridge slot and each
 * re-syncs host time. Tasks run strictly one after another; a failed task
 * rejects its own caller but never blocks the ones queued behind it.
 * `busy()` is true while a task body runs (the real-phone connect refuses then).
 */
export interface InstallQueue {
  <T>(task: () => Promise<T>): Promise<T>;
  busy(): boolean;
}

export function makeInstallQueue(): InstallQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let running = 0;
  const body = async <T>(task: () => Promise<T>): Promise<T> => {
    running++;
    try { return await task(); } finally { running--; }
  };
  const queue = (<T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(() => body(task), () => body(task));
    tail = run.catch(() => undefined);
    return run;
  }) as InstallQueue;
  queue.busy = () => running > 0;
  return queue;
}
