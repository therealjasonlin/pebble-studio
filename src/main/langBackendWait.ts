import type { DriverKind } from "./backend/driverFactory.js";
import type { ReadyGate } from "./readyGate.js";

/** How long a renderer request waits for backend:init before answering anyway. */
export const BACKEND_READY_TIMEOUT_MS = 15_000;

/** Shown when backend:init hasn't finished within the wait (not the not-supported copy). */
export const LANG_STILL_STARTING = "Still starting — try again in a moment";

/**
 * Builds the language-controller getter: waits (bounded) for backend:init, then
 * returns the controller only on the windows-native backend, else null.
 * Throws LANG_STILL_STARTING when init hasn't finished in time (logged), and the
 * recorded error when init failed; the lang handlers surface either as `{ error }`.
 */
export function makeGatedLangGetter<T>(deps: {
  gate: ReadyGate;
  getKind: () => DriverKind | null;
  build: () => Promise<T>;
  timeoutMs?: number;
  log?: (m: string) => void;
}): () => Promise<T | null> {
  return async () => {
    const timeoutMs = deps.timeoutMs ?? BACKEND_READY_TIMEOUT_MS;
    if (!(await deps.gate.wait(timeoutMs))) {
      (deps.log ?? ((m: string) => console.warn(m)))(`[lang] backend not ready after ${timeoutMs} ms`);
      throw new Error(LANG_STILL_STARTING);
    }
    const failed = deps.gate.error();
    if (failed) throw new Error(failed);
    if (deps.getKind() !== "windows-native") return null;
    return deps.build();
  };
}
