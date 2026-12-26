import type { BootToken } from "./backend/bootEmulator.js";

/**
 * Cancel `prev` (a boot or an earlier loaded:clear still in flight) and return a
 * fresh token for the work about to start, so the older run's follow-ups stop.
 */
export function replaceBootToken(prev: BootToken | null): BootToken {
  if (prev) prev.cancelled = true;
  return { cancelled: false };
}
