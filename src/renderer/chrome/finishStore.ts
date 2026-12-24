import type { PlatformId } from "../../shared/types";
import { resolveFinish } from "./frames.js";

const keyFor = (p: PlatformId): string => `pebble-studio:finish:${p}`;
const OLD_BEZEL_KEY = "pebble-studio:screen-bezel";

/** The saved finish key for a platform; an unknown or missing value gives the model's first finish. */
export function loadFinish(p: PlatformId, store: Storage = localStorage): string {
  return resolveFinish(p, store.getItem(keyFor(p))).key;
}

export function saveFinish(p: PlatformId, key: string, store: Storage = localStorage): void {
  store.setItem(keyFor(p), key);
}

/** One-time move of the old white/black screen-bezel choice onto the round models' finishes.
 *  Never overwrites a saved finish; always removes the old key once read. */
export function migrateBezel(store: Storage = localStorage): void {
  const old = store.getItem(OLD_BEZEL_KEY);
  if (old === null) return;
  const map: Record<string, Partial<Record<PlatformId, string>>> = {
    white: { chalk: "silver", gabbro: "silver" },
    black: { chalk: "black20", gabbro: "black" },
  };
  const target = Object.prototype.hasOwnProperty.call(map, old) ? map[old] : undefined;
  if (target) {
    for (const p of ["chalk", "gabbro"] as const) {
      if (store.getItem(keyFor(p)) === null && target[p]) saveFinish(p, target[p]!, store);
    }
  }
  store.removeItem(OLD_BEZEL_KEY);
}
