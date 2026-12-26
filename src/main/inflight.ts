/**
 * Tracks overlapping async runs of one kind (e.g. emulator teardowns). `idle()`
 * resolves only when NONE is in flight, including an older run that outlives a
 * newer one: two overlapping stops can finish out of order, and a boot must not
 * start while the older stop's kill sweep can still hit the new stack.
 */
export interface Inflight {
  run<T>(fn: () => Promise<T>): Promise<T>;
  idle(): Promise<void>;
  busy(): boolean;
}

export function makeInflight(): Inflight {
  const running = new Set<Promise<unknown>>();
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const p = fn();
      running.add(p);
      void p.catch(() => {}).finally(() => { running.delete(p); });
      return p;
    },
    async idle(): Promise<void> {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
    busy: () => running.size > 0,
  };
}
