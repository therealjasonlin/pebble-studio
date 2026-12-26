import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  PhoneLink, ADB_MISSING, ADB_LINK, NO_DEVICE, UNAUTHORIZED, NO_APP, NEEDS_NATIVE, NEEDS_BOARD, NO_ANSWER, PHONE_PAUSED,
  RELAY_FAILED, USB_LINK_FAILED, INSTALL_BUSY,
} from "../../src/main/backend/phoneLink.js";
import type { PhoneLinkStatus } from "../../src/shared/phone.js";

type R = { code: number; stdout: string; stderr: string };
const ok = (stdout = ""): R => ({ code: 0, stdout, stderr: "" });
const fail = (stderr = "err"): R => ({ code: 1, stdout: "", stderr });

const DEVICES_ONE = "List of devices attached\nABC123\tdevice\n\n";

function mk(opts: {
  adb?: string | null; port?: number | null; kind?: "windows-native" | "other";
  script?: Record<string, R | (() => R | Promise<R>)>;
  installBusy?: () => boolean;
} = {}) {
  const script: Record<string, R | (() => R | Promise<R>)> = {
    "devices": ok(DEVICES_ONE),
    "-s ABC123 shell getprop ro.product.model": ok("Pixel 8\n"),
    "-s ABC123 shell pm path coredevices.coreapp": ok("package:/data/app/base.apk\n"),
    "-s ABC123 get-state": ok("device\n"),
    ...opts.script,
  };
  const adbCalls: string[] = [];
  const run = vi.fn(async (args: string[]) => {
    const k = args.join(" ");
    adbCalls.push(k);
    const v = script[k];
    if (v === undefined) return ok("");
    return typeof v === "function" ? v() : v;
  });
  const relays: { args: string[]; line: (l: string) => void; exit: (c: number | null) => void; kill: ReturnType<typeof vi.fn> }[] = [];
  const spawnRelay = vi.fn((args: string[], onLine: (l: string) => void, onExit: (c: number | null) => void) => {
    const kill = vi.fn();
    relays.push({ args, line: onLine, exit: onExit, kill });
    return { kill };
  });
  const events: PhoneLinkStatus[] = [];
  const onConnected = vi.fn();
  const onDisconnected = vi.fn();
  const log = vi.fn();
  const link = new PhoneLink({
    findAdb: () => (opts.adb === undefined ? "C:\\pt\\adb.exe" : opts.adb),
    adb: () => run,
    pypkjsPort: () => (opts.port === undefined ? 51461 : opts.port),
    backendKind: () => opts.kind ?? "windows-native",
    spawnRelay, onConnected, onDisconnected,
    emit: (s) => events.push(s),
    log,
    installBusy: opts.installBusy ?? (() => false),
  });
  return { link, run, adbCalls, relays, spawnRelay, events, onConnected, onDisconnected, script, log };
}

function deferred(): { promise: Promise<R>; resolve: (r: R) => void } {
  let resolve!: (r: R) => void;
  const promise = new Promise<R>((res) => { resolve = res; });
  return { promise, resolve };
}

/** Let pending promise chains (scripted adb calls) settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** Start connect, answer the relay's LISTENING, and wait for `waiting`. */
async function toWaiting(t: ReturnType<typeof mk>): Promise<PhoneLinkStatus> {
  const p = t.link.connectUsb();
  await flush();
  expect(t.relays).toHaveLength(1);
  t.relays[0].line("LISTENING 40001");
  return p;
}

describe("phoneLink", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("exports the exact copy", () => {
    expect(PHONE_PAUSED).toBe("Your phone is connected, so Studio's built-in phone is paused. Disconnect it to use this.");
    expect(ADB_MISSING).toBe("Install Android platform-tools to connect over USB");
    expect(ADB_LINK).toBe("https://developer.android.com/tools/releases/platform-tools");
    expect(NO_DEVICE).toBe("Plug in your phone and turn on USB debugging");
    expect(UNAUTHORIZED).toBe("Accept the USB debugging prompt on your phone");
    expect(NO_APP).toBe("Install the Pebble app on your phone first");
    expect(NEEDS_NATIVE).toBe("Connecting a real phone needs the native Windows backend.");
    expect(NEEDS_BOARD).toBe("Start the emulator first.");
    expect(NO_ANSWER).toBe("The Pebble app didn't connect. Open it on your phone and try again.");
  });

  it("refuses on the wrong backend", async () => {
    const t = mk({ kind: "other" });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: NEEDS_NATIVE });
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses with no live board", async () => {
    const t = mk({ port: null });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: NEEDS_BOARD });
    expect(t.run).not.toHaveBeenCalled();
  });

  it("adb missing returns ADB_MISSING with link", async () => {
    const t = mk({ adb: null });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: ADB_MISSING, link: ADB_LINK });
    expect(t.events.at(-1)).toEqual({ state: "error", message: ADB_MISSING, link: ADB_LINK });
  });

  it("no device", async () => {
    const t = mk({ script: { devices: ok("List of devices attached\n\n") } });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: NO_DEVICE });
  });

  it("ignores non-device noise lines when counting devices", async () => {
    const t = mk({ script: { devices: ok("adb server version (41) doesn't match this client (39); killing...\nList of devices attached\n") } });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: NO_DEVICE });
  });

  it("all unauthorized", async () => {
    const t = mk({ script: { devices: ok("List of devices attached\nA\tunauthorized\nB\tunauthorized\n") } });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: UNAUTHORIZED });
    expect(t.spawnRelay).not.toHaveBeenCalled();
  });

  it("multiple devices returns choose", async () => {
    const t = mk({
      script: {
        devices: ok("List of devices attached\nAAA\tdevice\nBBB\tdevice\n"),
        "-s AAA shell getprop ro.product.model": ok("Pixel 8\n"),
        "-s BBB shell getprop ro.product.model": ok("Galaxy S24\n"),
      },
    });
    const s = await t.link.connectUsb();
    expect(s).toEqual({
      state: "idle",
      devices: [
        { serial: "AAA", state: "device", model: "Pixel 8" },
        { serial: "BBB", state: "device", model: "Galaxy S24" },
      ],
    });
    expect(t.spawnRelay).not.toHaveBeenCalled();
  });

  it("a given serial picks that device", async () => {
    const t = mk({
      script: {
        devices: ok("List of devices attached\nAAA\tdevice\nABC123\tdevice\n"),
      },
    });
    const p = t.link.connectUsb("ABC123");
    await flush();
    t.relays[0].line("LISTENING 40001");
    expect(await p).toEqual({ state: "waiting", label: "Pixel 8" });
    expect(t.adbCalls).toContain("-s ABC123 reverse tcp:40001 tcp:40001");
  });

  it("a given serial that is not listed is NO_DEVICE", async () => {
    const t = mk();
    expect(await t.link.connectUsb("ZZZ")).toEqual({ state: "error", message: NO_DEVICE });
  });

  it("app not installed", async () => {
    const t = mk({ script: { "-s ABC123 shell pm path coredevices.coreapp": fail("") } });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: NO_APP });
    const t2 = mk({ script: { "-s ABC123 shell pm path coredevices.coreapp": ok("") } });
    expect(await t2.link.connectUsb()).toEqual({ state: "error", message: NO_APP });
    expect(t2.spawnRelay).not.toHaveBeenCalled();
  });

  it("happy path: waiting then connected", async () => {
    const t = mk();
    const p = t.link.connectUsb();
    await flush();
    expect(t.relays).toHaveLength(1);
    expect(t.relays[0].args).toEqual(["--port", "51461"]);
    expect(t.adbCalls.some((c) => c.includes("reverse"))).toBe(false);
    t.relays[0].line("LISTENING 40001");
    expect(await p).toEqual({ state: "waiting", label: "Pixel 8" });
    const ri = t.adbCalls.indexOf("-s ABC123 reverse tcp:40001 tcp:40001");
    const bi = t.adbCalls.findIndex((c) => c.startsWith("-s ABC123 shell am broadcast") && c.includes("--ei port 40001"));
    expect(ri).toBeGreaterThanOrEqual(0);
    expect(bi).toBeGreaterThan(ri);
    t.relays[0].line("CONNECTED");
    expect(t.link.status()).toEqual({ state: "connected", label: "Pixel 8" });
    expect(t.link.isConnected()).toBe(true);
    expect(t.onConnected).toHaveBeenCalledTimes(1);
    expect(t.events.at(-1)).toEqual({ state: "connected", label: "Pixel 8" });
  });

  it("phone app disconnect returns to waiting and resumes", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    t.relays[0].line("DISCONNECTED phone-closed");
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    expect(t.link.status()).toEqual({ state: "waiting", label: "Pixel 8" });
    expect(t.relays[0].kill).not.toHaveBeenCalled();
    // A reconnect from the phone app goes back to connected.
    t.relays[0].line("CONNECTED");
    expect(t.link.status().state).toBe("connected");
    expect(t.onConnected).toHaveBeenCalledTimes(2);
  });

  it("no answer in 20 s errors NO_ANSWER and cleans up", async () => {
    const t = mk();
    await toWaiting(t);
    await vi.advanceTimersByTimeAsync(19999);
    expect(t.link.status().state).toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(t.relays[0].kill).toHaveBeenCalled();
    expect(t.adbCalls).toContain("-s ABC123 reverse --remove tcp:40001");
    expect(t.link.status()).toEqual({ state: "error", message: NO_ANSWER });
    expect(t.onDisconnected).not.toHaveBeenCalled();
  });

  it("CONNECTED cancels the no-answer timeout", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    await vi.advanceTimersByTimeAsync(25000);
    expect(t.link.status().state).toBe("connected");
  });

  it("unplug while connected resumes within one poll", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.link.status().state).toBe("connected"); // get-state still says device
    t.script["-s ABC123 get-state"] = fail("error: no devices/emulators found");
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    expect(t.link.status()).toEqual({ state: "idle" });
    expect(t.relays[0].kill).toHaveBeenCalled();
    expect(t.adbCalls).toContain("-s ABC123 reverse --remove tcp:40001");
  });

  it("a non-device get-state also tears down", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    t.script["-s ABC123 get-state"] = ok("offline\n");
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(t.link.status()).toEqual({ state: "idle" });
  });

  it("relay exit tears down", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    t.relays[0].exit(1);
    await flush();
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    expect(t.link.status()).toEqual({ state: "idle" });
    expect(t.adbCalls).toContain("-s ABC123 reverse --remove tcp:40001");
  });

  it("board stop while connected tears down", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    await t.link.onBoardStopped();
    expect(t.relays[0].kill).toHaveBeenCalled();
    expect(t.adbCalls).toContain("-s ABC123 reverse --remove tcp:40001");
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    expect(t.link.status()).toEqual({ state: "idle" });
    expect(t.link.isConnected()).toBe(false);
    // Stale relay output after teardown is ignored.
    t.relays[0].line("CONNECTED");
    expect(t.link.status()).toEqual({ state: "idle" });
    expect(t.onConnected).toHaveBeenCalledTimes(1);
  });

  it("disconnect() tears down and ignores reverse --remove errors", async () => {
    const t = mk({ script: { "-s ABC123 reverse --remove tcp:40001": fail("not found") } });
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    expect(await t.link.disconnect()).toEqual({ state: "idle" });
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    // No more polling after teardown.
    const n = t.adbCalls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(t.adbCalls.length).toBe(n);
  });

  it("board stop during connect aborts and kills the relay", async () => {
    const t = mk();
    const p = t.link.connectUsb();
    await flush();
    await t.link.onBoardStopped();
    t.relays[0].line("LISTENING 40001");
    expect(await p).toEqual({ state: "idle" });
    expect(t.relays[0].kill).toHaveBeenCalled();
    expect(t.adbCalls.some((c) => c.includes("broadcast"))).toBe(false);
  });

  it("board stop during the adb checks never spawns the relay", async () => {
    let release!: (r: R) => void;
    const t = mk();
    t.run.mockImplementationOnce((args: string[]) => {
      t.adbCalls.push(args.join(" "));
      return new Promise<R>((res) => { release = res; });
    });
    const p = t.link.connectUsb();
    await flush();
    await t.link.onBoardStopped();
    release(ok(DEVICES_ONE));
    expect(await p).toEqual({ state: "idle" });
    expect(t.spawnRelay).not.toHaveBeenCalled();
  });

  it("relay exit before LISTENING errors RELAY_FAILED and logs its ERR text", async () => {
    const t = mk();
    const p = t.link.connectUsb();
    await flush();
    t.relays[0].line("ERR cannot reach pypkjs");
    t.relays[0].exit(2);
    expect(await p).toEqual({ state: "error", message: RELAY_FAILED });
    expect(RELAY_FAILED).toBe("The phone relay didn't start.");
    expect(t.log.mock.calls.flat().join("\n")).toContain("cannot reach pypkjs");
    expect(t.adbCalls.some((c) => c.includes("reverse"))).toBe(false);
  });

  it("reverse failure errors USB_LINK_FAILED, logs adb stderr, and cleans up", async () => {
    const t = mk({ script: { "-s ABC123 reverse tcp:40001 tcp:40001": fail("error: closed") } });
    expect(USB_LINK_FAILED).toBe("Couldn't set up the USB link to your phone.");
    expect(await toWaiting(t)).toEqual({ state: "error", message: USB_LINK_FAILED });
    expect(t.log.mock.calls.flat().join("\n")).toContain("error: closed");
    expect(t.relays[0].kill).toHaveBeenCalled();
    expect(t.adbCalls.some((c) => c.includes("broadcast"))).toBe(false);
  });

  it("broadcast failure errors USB_LINK_FAILED", async () => {
    const t = mk({ script: { "-s ABC123 shell am broadcast -a coredevices.coreapp.ADD_QEMU_WATCH -n coredevices.coreapp/coredevices.coreapp.debug.QemuSetupReceiver --es host 127.0.0.1 --ei port 40001 --ez connect true": fail("Security exception") } });
    expect(await toWaiting(t)).toEqual({ state: "error", message: USB_LINK_FAILED });
    expect(t.log.mock.calls.flat().join("\n")).toContain("Security exception");
    expect(t.adbCalls).toContain("-s ABC123 reverse --remove tcp:40001");
  });

  it("adb devices exiting non-zero logs a line and maps to NO_DEVICE", async () => {
    const t = mk({ script: { devices: fail("cannot connect to daemon") } });
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: NO_DEVICE });
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(String(t.log.mock.calls[0][0])).toContain("cannot connect to daemon");
  });

  it("board stop during pm path leaves idle, not NO_APP", async () => {
    const d = deferred();
    const t = mk({ script: { "-s ABC123 shell pm path coredevices.coreapp": () => d.promise } });
    const p = t.link.connectUsb();
    await flush();
    await t.link.onBoardStopped();
    d.resolve(fail(""));
    expect(await p).toEqual({ state: "idle" });
    expect(t.events.some((e) => e.message === NO_APP)).toBe(false);
  });

  it("board stop during a poll-triggered teardown shares it: onDisconnected has run, idle emitted once", async () => {
    const d = deferred();
    const t = mk({ script: { "-s ABC123 reverse --remove tcp:40001": () => d.promise } });
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    t.script["-s ABC123 get-state"] = fail("gone");
    await vi.advanceTimersByTimeAsync(3000); // poll teardown starts, blocks on reverse --remove
    let stopped = false;
    const s = t.link.onBoardStopped().then(() => { stopped = true; });
    await flush();
    expect(stopped).toBe(false);
    d.resolve(ok());
    await s;
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    expect(t.events.filter((e) => e.state === "idle")).toHaveLength(1);
    expect(t.adbCalls.filter((c) => c.includes("--remove"))).toHaveLength(1);
  });

  it("NO_ANSWER emits the error without a transient idle", async () => {
    const t = mk();
    await toWaiting(t);
    const n = t.events.length;
    await vi.advanceTimersByTimeAsync(20000);
    await flush();
    expect(t.events.slice(n)).toEqual([{ state: "error", message: NO_ANSWER }]);
  });

  it("a connect started during the NO_ANSWER teardown is not overwritten", async () => {
    const d = deferred();
    const t = mk({ script: { "-s ABC123 reverse --remove tcp:40001": () => d.promise } });
    await toWaiting(t);
    await vi.advanceTimersByTimeAsync(20000); // teardown blocks on reverse --remove
    const p = t.link.connectUsb();
    d.resolve(ok());
    await flush();
    expect(t.relays).toHaveLength(2);
    t.relays[1].line("LISTENING 40002");
    expect(await p).toEqual({ state: "waiting", label: "Pixel 8" });
    await flush();
    expect(t.link.status()).toEqual({ state: "waiting", label: "Pixel 8" });
  });

  it("connect while connected is a no-op", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    const before = t.adbCalls.length;
    expect(await t.link.connectUsb()).toEqual({ state: "connected", label: "Pixel 8" });
    expect(t.spawnRelay).toHaveBeenCalledTimes(1);
    expect(t.adbCalls.length).toBe(before);
  });

  it("connect while waiting is a no-op", async () => {
    const t = mk();
    await toWaiting(t);
    expect(await t.link.connectUsb()).toEqual({ state: "waiting", label: "Pixel 8" });
    expect(t.spawnRelay).toHaveBeenCalledTimes(1);
  });
  it("connect refuses while an install is running", async () => {
    let busy = true;
    const t = mk({ installBusy: () => busy });
    expect(INSTALL_BUSY).toBe("Wait for the install to finish, then connect your phone.");
    expect(await t.link.connectUsb()).toEqual({ state: "error", message: INSTALL_BUSY });
    expect(t.run).not.toHaveBeenCalled();
    expect(t.spawnRelay).not.toHaveBeenCalled();
    busy = false;
    await toWaiting(t);
    expect(t.link.status().state).toBe("waiting");
  });

  it("isActive covers connecting, waiting and connected", async () => {
    const t = mk();
    expect(t.link.isActive()).toBe(false);
    const p = t.link.connectUsb();
    expect(t.link.isActive()).toBe(true); // connecting: an install could collide with the takeover
    await flush();
    t.relays[0].line("LISTENING 40001");
    await p;
    expect(t.link.isActive()).toBe(true); // waiting
    t.relays[0].line("CONNECTED");
    expect(t.link.isActive()).toBe(true);
    await t.link.disconnect();
    expect(t.link.isActive()).toBe(false);
  });

  it("emulator-closed tears down to idle", async () => {
    const t = mk();
    await toWaiting(t);
    t.relays[0].line("CONNECTED");
    t.relays[0].line("DISCONNECTED emulator-closed");
    await flush();
    expect(t.relays[0].kill).toHaveBeenCalled();
    expect(t.adbCalls).toContain("-s ABC123 reverse --remove tcp:40001");
    expect(t.onDisconnected).toHaveBeenCalledTimes(1);
    expect(t.link.status()).toEqual({ state: "idle" });
    // No lingering no-answer timer re-enters waiting/error later.
    await vi.advanceTimersByTimeAsync(25000);
    expect(t.link.status()).toEqual({ state: "idle" });
  });

  it("ready plus unauthorized asks to choose", async () => {
    const t = mk({
      script: {
        devices: ok("List of devices attached\nAAA\tdevice\nBBB\tunauthorized\n"),
        "-s AAA shell getprop ro.product.model": ok("Pixel 8\n"),
      },
    });
    expect(await t.link.connectUsb()).toEqual({
      state: "idle",
      devices: [
        { serial: "AAA", state: "device", model: "Pixel 8" },
        { serial: "BBB", state: "unauthorized" },
      ],
    });
    expect(t.spawnRelay).not.toHaveBeenCalled();
  });
});
