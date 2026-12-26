import type { ReadyGate } from "./readyGate.js";

/** How long a renderer request waits for backend:init before answering anyway. */
export const BACKEND_READY_TIMEOUT_MS = 15_000;

/**
 * Builds the language-controller getter: waits (bounded) for backend:init, then
 * returns the controller only on the windows-native backend, else null.
 */
export function makeGatedLangGetter<T>(deps: {
  gate: ReadyGate;
  getKind: () => string | null;
  build: () => Promise<T>;
  timeoutMs?: number;
}): () => Promise<T | null> {
  return async () => {
    await deps.gate.wait(deps.timeoutMs ?? BACKEND_READY_TIMEOUT_MS);
    if (deps.getKind() !== "windows-native") return null;
    return deps.build();
  };
}
