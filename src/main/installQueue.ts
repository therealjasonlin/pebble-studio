/**
 * One shared in-process queue for everything that runs `pebble install`: two
 * concurrent installs contend for the single pypkjs bridge slot and each
 * re-syncs host time. Tasks run strictly one after another; a failed task
 * rejects its own caller but never blocks the ones queued behind it.
 */
export function makeInstallQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}
