import type { PlatformId, ButtonId, ButtonAction } from "../../shared/types.js";
import type { BootToken, OnStep } from "./bootEmulator.js";

export interface RunResult { code: number; stdout: string; stderr: string; }
export type Runner = (cmd: string, args: string[], env?: Record<string, string>, timeoutMs?: number) => Promise<RunResult>;
export interface VncEndpoint { host: string; port: number; wsPath: string; }

/** Result of a health-activation attempt. `status` is the BlobResponse code
 * (1 === Success); null when the helper produced no parseable status. */
export interface HealthActivateResult { ok: boolean; status: number | null; detail: string; }

/** Handle for a live app-log stream. `viaChannel` marks a stream riding the
 * persistent input helper's shared pypkjs connection (no extra bridge client) —
 * such a stream never needs pausing around installs/health ops. */
export interface AppLogHandle { kill(): void; viaChannel?: boolean; }

export interface BackendDriver {
  setPlatform(id: PlatformId): void;
  /** Boot the emulator. An optional cancellation token lets an in-flight boot
   * abort promptly (the boot's wait loops check it). An optional `onStep` receives
   * a label before each major boot step (for diagnostic boot notes). */
  start(id: PlatformId, token?: BootToken, onStep?: OnStep): Promise<VncEndpoint>;
  stop(): Promise<void>;
  /** Quit-path stop: skip the graceful `pebble kill` nicety and dispatch the
   * direct force-kill sweep immediately, so the kills land inside before-quit's
   * bounded window even when process enumeration is slow under load. Optional:
   * callers fall back to stop(). */
  stopFast?(): Promise<void>;
  /** Reap orphaned emulator processes left by a prior session (crash / "End
   * process" / a failed teardown). Called once at startup before the first boot.
   * Optional: only the windows-native driver implements it. */
  reap?(): Promise<void>;
  install(pbwPath: string): Promise<void>;
  /** Run a raw `pebble <args>` against the live emulator (e.g. `plugins list`). Optional: native drivers only. */
  runPebble?(args: string[], opts?: { timeoutMs?: number }): Promise<RunResult>;
  /** Spawn a long-lived `pebble <args>` child against the running board (adds `--emulator <board> --vnc`). Optional: native Windows only. */
  spawnPebble?(args: string[], onLine: (l: string) => void, onExit: (code: number | null) => void): { kill(): void };
  /** Spawn a long-lived bundled-python helper script (`python -I script args…`). Optional: native Windows only. */
  spawnHelper?(scriptPath: string, args: string[], onLine: (l: string) => void, onExit: (code: number | null) => void): { kill(): void };
  button(id: ButtonId, action: ButtonAction): Promise<void>;
  accelTap(): Promise<void>;
  setTime(value: string, opts?: { utc?: boolean }): Promise<void>;
  /** Push the watch's UTC offset (minutes) via a raw SetUTC — the only lever that
   * moves the displayed time on qemu-pebble (see timeController's contract).
   * `tzName` (IANA zone) is sent as the SetUTC tz_name; falls back to "UTC±h". */
  setTzOffset(offsetMin: number, tzName?: string): Promise<void>;
  /** Write the qemu time-shim control file (true custom date/freeze/rate).
   * target=null keeps the current fake time; rate 0=frozen, 1=real, N=N×. */
  setFakeTime(targetUnix: number | null, rate: number): Promise<void>;
  /** Deploy + verify the LD_PRELOAD time shim (cached). False ⇒ fall back to
   * utc_offset-only behavior. */
  ensureTimeShim(): Promise<boolean>;
  timeFormat(hour24: boolean): Promise<void>;
  bluetooth(connected: boolean): Promise<void>;
  battery(percent: number, charging: boolean): Promise<void>;
  /** Activate Pebble Health on the running emulator (BlobDB Prefs INSERT over
   * pypkjs). Never throws — returns the BlobResponse status so callers can log/
   * surface success vs. skip. Safe to call when health is already active. */
  activateHealth(): Promise<HealthActivateResult>;
  screenshot(outPath: string): Promise<void>;
  /** BACKLIGHT-FREE framebuffer screenshot over the watch protocol (libpebble2
   * Screenshot service, endpoint 8000 — bright regardless of the LCD backlight),
   * written to `outPath` as PNG. Resolves true on success, false on ANY failure
   * (unsupported driver, no emulator, helper/grab error, timeout) so the caller
   * can fall back to the VNC-canvas + backlight grab. Only the windows-native
   * driver implements it (reusing the persistent input helper's pypkjs socket);
   * the others return false. */
  screenshotFramebuffer(outPath: string): Promise<boolean>;
  /** Wipe all emulator data for the current SDK version. The emulator cannot
   * survive a wipe; caller must reboot afterward. */
  wipe(): Promise<void>;
  timelineQuickView(on: boolean): Promise<void>;
  /** Push SetUTC of the (faked) current time to the running watch. Optional
   * (windows-native only); drives timeController's CLOCK_KEEPALIVE. */
  syncClock?(): Promise<void>;
  /** Insert a short-lived sample timeline pin so the quick-view peek is visible.
   * Optional: only the windows-native driver implements it (native/WSL keep the
   * peek-only behavior). `pinTimeUnix` is absolute watch UTC seconds. */
  insertSamplePin?(pinTimeUnix: number, title: string): Promise<void>;
  /** Remove the sample pin inserted by insertSamplePin. Optional (see above). */
  deleteSamplePin?(): Promise<void>;
  /** Stream the emulator app log (`pebble logs`) as whole lines until killed.
   * Optional: windows-native + native + WSL implement it; returns null when the
   * driver/stack can't stream (caller shows an empty panel). */
  streamLogs?(id: PlatformId, onLine: (line: string) => void): AppLogHandle | null;
  /**
   * Create a QEMU snapshot bundle for `board` after a COLD boot reached Live, so
   * the NEXT launch restores instantly. Fire-and-forget: reads the qemu monitor
   * port, drives stop→migrate→cont, copies the SPI, and writes the bundle meta.
   * NEVER throws. `isCancelled` aborts promptly if the emulator stops mid-create.
   * Optional: only the windows-native driver implements it. */
  createSnapshotAfterLive?(board: PlatformId, isCancelled?: () => boolean): Promise<void>;
}
