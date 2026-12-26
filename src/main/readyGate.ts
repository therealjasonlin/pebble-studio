/** Answer for a request that gave up waiting on backend:init (shared by the gated handlers). */
export const STILL_STARTING = "Still starting — try again in a moment";

/**
 * A one-shot "backend ready" gate. Renderer-triggered handlers that depend on the
 * backend kind (set by `backend:init`) await `wait()` so a request that arrives
 * during startup is answered after init instead of being wrongly refused.
 * `open()` releases every waiter; a failed init calls `fail(message)`, which also
 * releases them (none hang) and records the message so waiters can show the real
 * error. `wait()` never rejects and gives up after `timeoutMs`.
 */
export interface ReadyGate {
  open(): void;
  /** Init failed: release every waiter and record why. */
  fail(error: string): void;
  isOpen(): boolean;
  /** The recorded init failure, or null (none, or a later init succeeded). */
  error(): string | null;
  /** Resolves true once open (or failed), or false if the timeout elapsed first. */
  wait(timeoutMs: number): Promise<boolean>;
}

export function makeReadyGate(): ReadyGate {
  let opened = false;
  let failure: string | null = null;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return {
    open() { failure = null; opened = true; release(); },
    fail(error) { failure = error; opened = true; release(); },
    isOpen: () => opened,
    error: () => failure,
    wait(timeoutMs) {
      if (opened) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        void ready.then(() => { clearTimeout(timer); resolve(true); });
      });
    },
  };
}
