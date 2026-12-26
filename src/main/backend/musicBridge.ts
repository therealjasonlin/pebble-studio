import type { MusicStatus, MusicTrack } from "../../shared/phone.js";
import { musicTrack, type PluginFixturesStore } from "./pluginFixtures.js";
import { STILL_STARTING, type ReadyGate } from "../readyGate.js";

export const MUSIC_STOPPED = "Music from this PC stopped. Turn it off and on to retry.";
export const MUSIC_NEEDS_NATIVE = "Music from this PC needs the native Windows backend.";
const KEY = "music/track";

/** The helper's only stdout contract: `TRACK <json MusicTrack|null>`. Anything else is ignored. */
export function parseBridgeLine(line: string): { track: MusicTrack | null } | null {
  const m = /^TRACK (.+)$/.exec(line.trim());
  if (!m) return null;
  let j: unknown;
  try { j = JSON.parse(m[1]); } catch { return null; }
  if (j === null) return { track: null };
  if (typeof j !== "object" || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (typeof o.title !== "string" || typeof o.artist !== "string" || typeof o.album !== "string") return null;
  return { track: { title: o.title, artist: o.artist, album: o.album, playing: o.playing === true } };
}

export interface MusicBridgeDeps {
  spawnHelper: (args: string[], onLine: (l: string) => void, onExit: (c: number | null) => void) => { kill(): void };
  /** The live pypkjs websocket port, or null when no board is live. */
  port: () => number | null;
  fixtures: Pick<PluginFixturesStore, "path" | "setPcMusicMarker" | "writeKeyRaw" | "musicDraft">;
  prefs: { pcMusic(): boolean; setPcMusic(on: boolean): void };
  emit: (s: MusicStatus) => void;
  backendKind: () => "windows-native" | "other";
}

/** Owns at most one pb-music-bridge.py child; `running` mirrors the real child state. No auto-respawn. */
export class MusicBridge {
  private child: { kill(): void } | null = null;
  private st: MusicStatus;
  private lastLogged = "";

  constructor(private readonly deps: MusicBridgeDeps) {
    this.st = { enabled: deps.prefs.pcMusic(), running: false, track: null };
  }

  status(): MusicStatus { return { ...this.st }; }

  private set(s: MusicStatus): MusicStatus {
    this.st = s;
    this.deps.emit({ ...s });
    return { ...s };
  }

  private killChild(): void {
    const c = this.child;
    this.child = null;
    if (c) { try { c.kill(); } catch { /* already gone */ } }
  }

  private start(): void {
    if (this.child) return;
    const port = this.deps.port();
    if (port == null) return;
    let handle: { kill(): void } | undefined;
    // The exit callback may fire synchronously from a fake spawn, before `handle` is assigned.
    const mine = { kill: (): void => handle?.kill() };
    this.child = mine;
    this.lastLogged = "";
    try {
      handle = this.deps.spawnHelper(
        ["--port", String(port), "--fixtures", this.deps.fixtures.path],
        (line) => {
          if (this.child !== mine) return;
          const p = parseBridgeLine(line);
          if (!p) {
            const t = line.trim();
            // A stuck failure repeats its ERR line every poll: log consecutive duplicates once.
            if (t && t !== this.lastLogged) { this.lastLogged = t; console.error(`[music] ${t}`); }
            return;
          }
          this.deps.fixtures.writeKeyRaw(KEY, p.track ? [musicTrack(p.track)] : []);
          this.set({ ...this.st, track: p.track });
        },
        () => {
          if (this.child !== mine) return; // a stopped/replaced child's exit is not news
          this.child = null;
          this.set({ enabled: this.st.enabled, running: false, track: null, error: MUSIC_STOPPED });
        },
      );
    } catch (err) {
      this.child = null;
      this.set({ enabled: this.st.enabled, running: false, track: null, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (this.child === mine) this.set({ enabled: this.st.enabled, running: true, track: null });
  }

  setEnabled(on: boolean): MusicStatus {
    if (on && this.deps.backendKind() !== "windows-native") {
      // Also drop a stale "on" left from a native session, and any child it started.
      this.killChild();
      this.deps.prefs.setPcMusic(false);
      return this.set({ enabled: false, running: false, track: null, error: MUSIC_NEEDS_NATIVE });
    }
    this.deps.prefs.setPcMusic(on);
    if (on) {
      this.deps.fixtures.setPcMusicMarker(true);
      this.killChild();
      this.set({ enabled: true, running: false, track: null });
      this.start();
    } else {
      this.killChild();
      this.deps.fixtures.setPcMusicMarker(false);
      const d = this.deps.fixtures.musicDraft();
      this.deps.fixtures.writeKeyRaw(KEY, d ? [musicTrack(d)] : null);
      this.set({ enabled: false, running: false, track: null });
    }
    return this.status();
  }

  /** A board just went live (runPostLive): start the helper if the user has it on. */
  onLive(): void {
    if (this.deps.prefs.pcMusic() && !this.child) this.start();
  }

  /** Teardown / board switch / reboot / quit: kill the helper, keep the saved preference. */
  stop(): MusicStatus {
    const was = this.child !== null || this.st.running;
    this.killChild();
    if (!was) return this.status();
    return this.set({ enabled: this.st.enabled, running: false, track: null });
  }
}

/**
 * The `music:setEnabled` handler body. Turning it on is refused while a real phone is
 * connected (`paused`), then waits (bounded) for backend:init so backendKind() is
 * known. Turning it on after a timeout answers STILL_STARTING, and after a failed
 * init answers with that init's real error; neither touches the pref.
 */
export function makeMusicSetEnabled(deps: {
  music: Pick<MusicBridge, "setEnabled" | "status">;
  gate: ReadyGate;
  paused: () => string | null;
  timeoutMs: number;
}): (on: unknown) => Promise<MusicStatus> {
  return async (on) => {
    if (on === true) { const p = deps.paused(); if (p) return { ...deps.music.status(), error: p }; } // turning it off is still allowed
    const ready = await deps.gate.wait(deps.timeoutMs);
    if (on === true) {
      // backendKind() is unknown until init finishes: never let a slow init read as
      // "not native" (that would clear the user's saved pref).
      if (!ready) return { ...deps.music.status(), error: STILL_STARTING };
      const failed = deps.gate.error();
      if (failed) return { ...deps.music.status(), error: failed };
    }
    return deps.music.setEnabled(on === true); // turning it off needs no backend kind
  };
}
