/**
 * A one-shot "backend ready" gate. Renderer-triggered handlers that depend on the
 * backend kind (set by `backend:init`) await `wait()` so a request that arrives
 * during startup is answered after init instead of being wrongly refused.
 * `open()` releases every waiter (also called when init fails, so none hang);
 * `wait()` never rejects and gives up after `timeoutMs`.
 */
export interface ReadyGate {
  open(): void;
  isOpen(): boolean;
  /** Resolves true once open, or false if the timeout elapsed first. */
  wait(timeoutMs: number): Promise<boolean>;
}

export function makeReadyGate(): ReadyGate {
  let opened = false;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return {
    open() { opened = true; release(); },
    isOpen: () => opened,
    wait(timeoutMs) {
      if (opened) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), timeoutMs);
        void ready.then(() => { clearTimeout(timer); resolve(true); });
      });
    },
  };
}
