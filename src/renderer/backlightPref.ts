/**
 * The backlight keepalive preference, shared by the toolbar Backlight toggle
 * (on/off) and Settings (the method). Before v3.2 Settings had one three-way
 * select ("back" | "motion" | "off"); the on/off now lives in its own key and is
 * derived from that old value the first time it's read.
 */
export type KeepaliveMethod = "back" | "motion";

const ALWAYS_KEY = "pebble-studio:backlight-always";
const METHOD_KEY = "pebble-studio:backlight-method";
/** Fired on window with `{ on: boolean }` whenever the always-on state changes. */
export const BACKLIGHT_ALWAYS_EVENT = "pebble-studio:backlight-always-changed";

/** Whether the always-on keepalive is on. Default off (it sends real presses or taps). */
export function loadBacklightAlways(store: Storage = localStorage): boolean {
  const v = store.getItem(ALWAYS_KEY);
  if (v === "true" || v === "false") return v === "true";
  const old = store.getItem(METHOD_KEY);
  return old === "back" || old === "motion";
}

/**
 * The keepalive method. Default "motion": a Back press every second navigates
 * the watch. Only an explicitly saved "back" (old or new key value) keeps Back;
 * the old "off" (or nothing saved) gives the default.
 */
export function loadBacklightMethod(store: Storage = localStorage): KeepaliveMethod {
  return store.getItem(METHOD_KEY) === "back" ? "back" : "motion";
}

export function saveBacklightMethod(m: KeepaliveMethod, store: Storage = localStorage): void {
  // Pin the on/off first, so it isn't re-derived from the new method value.
  if (store.getItem(ALWAYS_KEY) === null) store.setItem(ALWAYS_KEY, String(loadBacklightAlways(store)));
  store.setItem(METHOD_KEY, m);
}

/** Turn the always-on keepalive on or off: persist, tell main, announce. */
export function setBacklightAlways(
  on: boolean,
  api: (on: boolean) => Promise<unknown>,
  store: Storage = localStorage,
): void {
  store.setItem(ALWAYS_KEY, String(on));
  void api(on).catch(() => {});
  window.dispatchEvent(new CustomEvent(BACKLIGHT_ALWAYS_EVENT, { detail: { on } }));
}
