import type { LibraryEntry } from "../shared/types.js";

export interface ThumbDeps {
  stillRunning(path: string): boolean;
  snapshot(): Promise<Uint8Array | null>;
  save(uuid: string, png: Uint8Array): Promise<void>;
  refresh(): void;
}

/**
 * Capture a watchface thumbnail once it has been in the foreground for `delayMs`.
 * Does nothing for apps. Returns a cancel function (call it when something else
 * comes to the front so only the newest schedule fires).
 */
export function scheduleFaceThumb(e: LibraryEntry, deps: ThumbDeps, delayMs = 2000): () => void {
  if (!e.info || e.info.kind !== "face") return () => {};
  const uuid = e.info.uuid;
  let cancelled = false;
  const timer = setTimeout(() => {
    void (async () => {
      try {
        if (cancelled || !deps.stillRunning(e.path)) return;
        const png = await deps.snapshot();
        if (cancelled || !png || !deps.stillRunning(e.path)) return;
        await deps.save(uuid, png);
        if (!cancelled) deps.refresh();
      } catch (err) {
        console.error("[thumb] capture failed", err);
      }
    })();
  }, delayMs);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
