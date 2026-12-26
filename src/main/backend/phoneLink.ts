import { ADB_LINK, PHONE_PAUSED, UNAUTHORIZED, type AdbDevice, type PhoneLinkStatus } from "../../shared/phone.js";
import { PHONE_APP_PACKAGE, parseDevices, reverseArgs, reverseRemoveArgs, broadcastArgs, type AdbRun } from "./adb.js";

export { ADB_LINK, PHONE_PAUSED, UNAUTHORIZED };
export const ADB_MISSING = "Install Android platform-tools to connect over USB";
export const NO_DEVICE = "Plug in your phone and turn on USB debugging";
export const NO_APP = "Install the Pebble app on your phone first";
export const NEEDS_NATIVE = "Connecting a real phone needs the native Windows backend.";
export const NEEDS_BOARD = "Start the emulator first.";
export const NO_ANSWER = "The Pebble app didn't connect. Open it on your phone and try again.";
export const RELAY_FAILED = "The phone relay didn't start.";
export const USB_LINK_FAILED = "Couldn't set up the USB link to your phone.";
export const INSTALL_BUSY = "Wait for the install to finish, then connect your phone.";

/** A failure whose `message` is user-facing copy (raw details were already logged). */
class LinkError extends Error {}

const POLL_MS = 3000;
const ANSWER_TIMEOUT_MS = 20000;
const LISTEN_TIMEOUT_MS = 10000;
/** adb states that are real devices; anything else in `adb devices` output is noise. */
const DEVICE_STATES = new Set(["device", "unauthorized", "offline"]);

export interface PhoneLinkDeps {
  findAdb(): string | null;
  adb(exe: string): AdbRun;
  pypkjsPort(): number | null;                    // null: no live board
  backendKind(): "windows-native" | "other";
  spawnRelay(args: string[], onLine: (l: string) => void, onExit: (c: number | null) => void): { kill(): void };
  onConnected(): void;                            // pause features (ipc wiring, Task 5)
  onDisconnected(): void;                         // resume features + apps-changed
  emit(s: PhoneLinkStatus): void;
  /** A `pebble install` is running: passthrough would drop its PutBytes mid-transfer. */
  installBusy(): boolean;
  log?: (m: string) => void;                      // default console.error
  setInterval?: typeof setInterval; clearInterval?: typeof clearInterval;
  setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout;
}

/** One connect attempt / live link. Every async step checks it is still `this.session`. */
interface Session {
  run: AdbRun;
  serial: string;
  label: string;
  relay: { kill(): void } | null;
  tcpPort: number | null;       // set once the relay is LISTENING (reverse needs removing from then on)
  connected: boolean;
  answerTimer: ReturnType<typeof setTimeout> | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  polling: boolean;
}

/**
 * Owns the real-phone USB link: adb checks → relay helper → adb reverse + broadcast → waiting → connected.
 * At most one relay child; stale child callbacks are ignored by session identity.
 */
export class PhoneLink {
  private st: PhoneLinkStatus = { state: "idle" };
  private session: Session | null = null;
  private connecting = false;
  /** Bumped by every teardown, so an in-flight connect can tell it was cancelled (board stop, disconnect). */
  private epoch = 0;
  /** The in-flight teardown; a second teardown request shares it. */
  private tearing: Promise<void> | null = null;

  constructor(private readonly deps: PhoneLinkDeps) {}

  status(): PhoneLinkStatus { return copy(this.st); }
  isConnected(): boolean { return this.st.state === "connected"; }
  /** Connecting, waiting or connected: the phone holds (or may take over at any moment) the pypkjs link. */
  isActive(): boolean {
    return this.connecting || this.session !== null || this.st.state === "waiting" || this.st.state === "connected";
  }

  private log(m: string): void { (this.deps.log ?? ((x: string) => console.error(x)))(`[phone] ${m}`); }

  private set(s: PhoneLinkStatus): PhoneLinkStatus {
    this.st = s;
    this.deps.emit(copy(s));
    return copy(s);
  }

  private fail(message: string, extra: Partial<PhoneLinkStatus> = {}): PhoneLinkStatus {
    return this.set({ state: "error", message, ...extra });
  }

  private setT(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    return (this.deps.setTimeout ?? setTimeout)(fn, ms);
  }
  private clearT(h: ReturnType<typeof setTimeout>): void { (this.deps.clearTimeout ?? clearTimeout)(h); }

  async connectUsb(serial?: string): Promise<PhoneLinkStatus> {
    // A connect during a teardown waits for it, so the teardown's final status can't overwrite this one.
    if (this.tearing && !this.connecting) {
      this.connecting = true;
      try { await this.tearing; } finally { this.connecting = false; }
    }
    if (this.connecting || this.st.state === "waiting" || this.st.state === "connected") return this.status();
    if (this.deps.backendKind() !== "windows-native") return this.fail(NEEDS_NATIVE);
    const pyPort = this.deps.pypkjsPort();
    if (pyPort == null) return this.fail(NEEDS_BOARD);
    if (this.deps.installBusy()) return this.fail(INSTALL_BUSY);
    const exe = this.deps.findAdb();
    if (!exe) return this.fail(ADB_MISSING, { link: ADB_LINK });
    const run = this.deps.adb(exe);
    this.connecting = true;
    const ep = this.epoch;
    try {
      return await this.connectSteps(run, pyPort, () => this.epoch !== ep, serial);
    } catch (err) {
      if (this.epoch !== ep) return this.status();
      const message = err instanceof LinkError ? err.message : RELAY_FAILED;
      if (!(err instanceof LinkError)) this.log(err instanceof Error ? err.message : String(err));
      await this.teardown({ state: "error", message });
      return this.status();
    } finally {
      this.connecting = false;
    }
  }

  private async connectSteps(run: AdbRun, pyPort: number, stale: () => boolean, serial?: string): Promise<PhoneLinkStatus> {
    const list = await run(["devices"]);
    if (stale()) return this.status();
    if (list.code !== 0) {
      this.log(`adb devices exited ${list.code}: ${list.stderr.trim()}`);
      return this.fail(NO_DEVICE);
    }
    const devices = parseDevices(list.stdout).filter((d) => DEVICE_STATES.has(d.state));
    if (devices.length === 0) return this.fail(NO_DEVICE);
    if (devices.every((d) => d.state === "unauthorized")) return this.fail(UNAUTHORIZED);

    let dev: AdbDevice | undefined;
    if (serial) {
      dev = devices.find((d) => d.serial === serial);
      if (!dev) return this.fail(NO_DEVICE);
      if (dev.state === "unauthorized") return this.fail(UNAUTHORIZED);
      if (dev.state !== "device") return this.fail(NO_DEVICE);
    } else {
      const ready = devices.filter((d) => d.state === "device");
      if (ready.length === 0) return this.fail(devices.some((d) => d.state === "unauthorized") ? UNAUTHORIZED : NO_DEVICE);
      if (ready.length > 1 || devices.some((d) => d.state === "unauthorized")) {
        // No silent pick: return every listed device (with models) for the user to choose —
        // also one ready phone beside an unauthorized one (the user may mean the other).
        const withModels = await Promise.all(devices.map(async (d) => {
          if (d.state !== "device") return { ...d };
          const model = await this.model(run, d.serial);
          return model ? { ...d, model } : { ...d };
        }));
        if (stale()) return this.status();
        return this.set({ state: "idle", devices: withModels });
      }
      dev = ready[0];
    }

    const app = await run(["-s", dev.serial, "shell", "pm", "path", PHONE_APP_PACKAGE]);
    if (stale()) return this.status();
    if (app.code !== 0 || !app.stdout.trim()) return this.fail(NO_APP);

    const label = (await this.model(run, dev.serial)) ?? dev.model ?? dev.serial;
    if (stale()) return this.status();
    const sess: Session = {
      run, serial: dev.serial, label, relay: null, tcpPort: null, connected: false,
      answerTimer: null, pollTimer: null, polling: false,
    };
    this.session = sess;

    const tcpPort = await this.startRelay(sess, pyPort);
    if (this.session !== sess) return this.status();
    sess.tcpPort = tcpPort;

    const rev = await run(reverseArgs(sess.serial, tcpPort));
    if (this.session !== sess) return this.status();
    if (rev.code !== 0) {
      this.log(`adb reverse exited ${rev.code}: ${rev.stderr.trim()}`);
      throw new LinkError(USB_LINK_FAILED);
    }
    const bc = await run(broadcastArgs(sess.serial, tcpPort));
    if (this.session !== sess) return this.status();
    if (bc.code !== 0) {
      this.log(`adb broadcast exited ${bc.code}: ${bc.stderr.trim()}`);
      throw new LinkError(USB_LINK_FAILED);
    }

    // The relay may already have reported CONNECTED (fast phone) while we awaited the broadcast.
    if (sess.connected) return this.status();
    sess.answerTimer = this.setT(() => {
      sess.answerTimer = null;
      if (this.session !== sess || sess.connected) return;
      void this.teardown({ state: "error", message: NO_ANSWER });
    }, ANSWER_TIMEOUT_MS);
    return this.set({ state: "waiting", label });
  }

  private async model(run: AdbRun, serial: string): Promise<string | undefined> {
    try {
      const r = await run(["-s", serial, "shell", "getprop", "ro.product.model"]);
      const m = r.code === 0 ? r.stdout.trim() : "";
      return m || undefined;
    } catch { return undefined; }
  }

  /** Spawn the relay and resolve with its `LISTENING <port>`. */
  private startRelay(sess: Session, pyPort: number): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      let listening = false;
      let lastErr = "";
      let settled = false;
      const done = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer) this.clearT(timer);
        fn();
      };
      let timer: ReturnType<typeof setTimeout> | null = null;
      let handle: { kill(): void } | undefined;
      // Callbacks may fire synchronously from a fake spawn, before `handle` is assigned.
      sess.relay = { kill: (): void => handle?.kill() };
      handle = this.deps.spawnRelay(
        ["--port", String(pyPort)],
        (raw) => {
          if (this.session !== sess) { done(() => resolve(0)); return; }
          const line = raw.trim();
          const lm = /^LISTENING (\d+)$/.exec(line);
          if (lm && !listening) { listening = true; done(() => resolve(Number(lm[1]))); return; }
          if (line === "CONNECTED") { this.onRelayConnected(sess); return; }
          if (line.startsWith("DISCONNECTED")) { this.onRelayDisconnected(sess, line.slice("DISCONNECTED".length).trim()); return; }
          if (line.startsWith("ERR ")) { lastErr = line.slice(4); this.log(line); }
        },
        (code) => {
          if (!listening) {
            done(() => reject(new Error(`relay exited ${code ?? "?"} before LISTENING${lastErr ? `: ${lastErr}` : ""}`)));
            return;
          }
          if (this.session !== sess) return; // a torn-down relay's exit is not news
          sess.relay = null;
          void this.teardown();
        },
      );
      if (!settled) {
        timer = this.setT(() => done(() => reject(new Error(`no LISTENING from the relay${lastErr ? `: ${lastErr}` : ""}`))), LISTEN_TIMEOUT_MS);
      }
    });
  }

  private onRelayConnected(sess: Session): void {
    if (this.session !== sess || sess.connected) return;
    sess.connected = true;
    if (sess.answerTimer) { this.clearT(sess.answerTimer); sess.answerTimer = null; }
    this.set({ state: "connected", label: sess.label });
    this.deps.onConnected();
    // Keep polling from the first CONNECTED until teardown, so an unplug while waiting for a reconnect is caught too.
    if (!sess.pollTimer) {
      sess.pollTimer = (this.deps.setInterval ?? setInterval)(() => { void this.poll(sess); }, POLL_MS);
    }
  }

  private onRelayDisconnected(sess: Session, reason: string): void {
    if (this.session !== sess) return;
    // The emulator side closed: the relay's pypkjs port is dead, so waiting for the phone would never end.
    if (reason === "emulator-closed") { void this.teardown(); return; }
    if (!sess.connected) return;
    sess.connected = false;
    this.deps.onDisconnected();
    this.set({ state: "waiting", label: sess.label });
  }

  private async poll(sess: Session): Promise<void> {
    if (this.session !== sess || sess.polling) return;
    sess.polling = true;
    let alive = false;
    try {
      const r = await sess.run(["-s", sess.serial, "get-state"]);
      alive = r.code === 0 && r.stdout.trim() === "device";
    } catch { alive = false; }
    sess.polling = false;
    if (!alive && this.session === sess) await this.teardown();
  }

  /**
   * Kill the relay, remove the reverse, resume features if connected, then emit `final` (default idle) once.
   * A teardown already in flight is shared: awaiting it means onDisconnected has run.
   */
  private teardown(final: PhoneLinkStatus = { state: "idle" }): Promise<void> {
    if (this.tearing) return this.tearing;
    const ep = ++this.epoch;
    const sess = this.session;
    this.session = null;
    if (!sess) {
      if (this.st.state !== final.state || final.state === "error") this.set(final);
      return Promise.resolve();
    }
    if (sess.answerTimer) this.clearT(sess.answerTimer);
    if (sess.pollTimer) (this.deps.clearInterval ?? clearInterval)(sess.pollTimer);
    const relay = sess.relay;
    sess.relay = null;
    if (relay) { try { relay.kill(); } catch { /* already gone */ } }
    const p = (async (): Promise<void> => {
      if (sess.tcpPort != null) {
        try { await sess.run(reverseRemoveArgs(sess.serial, sess.tcpPort)); } catch { /* ignored */ }
      }
      if (sess.connected) { sess.connected = false; this.deps.onDisconnected(); }
      // Only the newest teardown speaks; a later connect waits on `tearing`, so it runs after this.
      if (this.epoch === ep) this.set(final);
    })().finally(() => { if (this.tearing === p) this.tearing = null; });
    this.tearing = p;
    return p;
  }

  async disconnect(): Promise<PhoneLinkStatus> {
    await this.teardown();
    return this.status();
  }

  /** Teardown / board switch: the relay's pypkjs is gone, so the link must not stay up. */
  async onBoardStopped(): Promise<void> {
    if (this.tearing) return this.tearing;
    if (!this.session && !this.connecting && this.st.state !== "waiting" && this.st.state !== "connected") return;
    await this.teardown();
  }
}

function copy(s: PhoneLinkStatus): PhoneLinkStatus {
  const c: PhoneLinkStatus = { ...s };
  if (s.devices) c.devices = s.devices.map((d) => ({ ...d }));
  return c;
}
