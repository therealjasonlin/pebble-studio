import { existsSync } from "node:fs";
import path from "node:path";
import { boardHasMic, type MicSource, type MicStatus } from "../../shared/phone.js";
import type { BackendDriver } from "./BackendDriver.js";
import { micArgs } from "./pebbleCli.js";

export const MIC_REFUSAL = "The microphone is on Time 2, Round 2 and Pebble 2 Duo.";

export interface MicControllerDeps {
  spawn: NonNullable<BackendDriver["spawnPebble"]>;
  board: () => string | null;
  emit: (s: MicStatus) => void;
  /** Injectable for tests; defaults to fs.existsSync. */
  exists?: (p: string) => boolean;
}

const clamp = (n: number, lo: number, hi: number): number =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo;

/** Owns at most one `pebble emu-mic` child; `running` mirrors the real child state. */
export class MicController {
  private child: { kill(): void } | null = null;
  private st: MicStatus = { running: false, source: null };
  /** The current status.error came from noteError (not from the mic child). */
  private noted = false;

  constructor(private readonly deps: MicControllerDeps) {}

  status(): MicStatus { return { ...this.st }; }

  private set(s: MicStatus): MicStatus {
    this.noted = false;
    this.st = s;
    this.deps.emit({ ...s });
    return { ...s };
  }

  private killChild(): void {
    const c = this.child;
    this.child = null;
    if (c) { try { c.kill(); } catch { /* already gone */ } }
  }

  private fail(error: string): MicStatus {
    return this.set({ running: false, source: null, error });
  }

  start(src: MicSource): MicStatus {
    this.killChild();
    if (!boardHasMic(this.deps.board())) return this.fail(MIC_REFUSAL);
    let clean: MicSource;
    switch (src?.kind) {
      case "live": clean = { kind: "live" }; break;
      case "tone": clean = { kind: "tone", hz: clamp(src.hz, 20, 20000), volume: clamp(src.volume, 0, 100) }; break;
      case "noise": clean = { kind: "noise", volume: clamp(src.volume, 0, 100) }; break;
      case "file": {
        const p = src.path;
        if (typeof p !== "string" || !path.win32.isAbsolute(p) || !/\.wav$/i.test(p)) return this.fail("Pick an absolute path to a .wav file.");
        if (!(this.deps.exists ?? existsSync)(p)) return this.fail("That .wav file doesn't exist.");
        clean = { kind: "file", path: p, loop: !!src.loop };
        break;
      }
      default: return this.fail("Unknown microphone source.");
    }
    let lastLine = "";
    let handle: { kill(): void };
    // The exit callback may fire synchronously from a fake spawn, before `handle` is assigned.
    const mine = { kill: (): void => handle?.kill() };
    try {
      handle = this.deps.spawn(
        micArgs(clean),
        (line) => {
          if (this.child !== mine) return;
          if (line.trim()) lastLine = line.trim();
          if (/PortAudio|sounddevice/i.test(line)) this.set({ ...this.st, error: line.trim() });
        },
        (code) => {
          if (this.child !== mine) return; // a replaced/stopped child's exit is not news
          this.child = null;
          // A noteError message belongs to the running mic only: at exit the child's own
          // last line wins over it, and a clean exit drops it.
          const real = this.noted ? undefined : this.st.error;
          const error = code ? (real ?? (lastLine || `emu-mic exited (code ${code})`)) : real;
          this.set({ running: false, source: null, ...(error ? { error } : {}) });
        },
      );
    } catch (err) {
      return this.fail(err instanceof Error ? err.message : String(err));
    }
    this.child = mine;
    return this.set({ running: true, source: clean });
  }

  /** Surface a non-fatal problem (e.g. a failed permission re-apply) through status.error. */
  noteError(error: string): void { this.set({ ...this.st, error }); this.noted = true; }

  /** A later permission apply succeeded: drop a noteError message (never a real mic error). */
  clearNote(): void {
    if (!this.noted) return;
    const rest: MicStatus = { ...this.st };
    delete rest.error;
    this.set(rest);
  }

  stop(): MicStatus {
    const was = this.child !== null || this.st.running;
    this.killChild();
    if (!was && !this.st.error) return this.status();
    return this.set({ running: false, source: null });
  }
}
