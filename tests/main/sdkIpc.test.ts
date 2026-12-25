import { describe, it, expect, vi, beforeEach } from "vitest";
import { BootAborted, type BootToken } from "../../src/main/backend/bootEmulator.js";

const handlers = new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>();
vi.mock("electron", () => ({
  ipcMain: { handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => Promise<unknown>) => { handlers.set(ch, fn); }, on: () => {} },
  app: { getPath: () => "C:\\tmp\\ud", isPackaged: false, getVersion: () => "0" },
  dialog: { showOpenDialog: async () => { events.push("dialog"); return { canceled: true, filePaths: [] }; } }, shell: {}, nativeTheme: { on: () => {} }, BrowserWindow: class {},
  net: { fetch: async () => { throw new Error("no network in tests"); } },
}));

// ── Handler-level harness: a fake driver whose boot hangs on its token, and a
// stubbed useSdk, so the real sdk:use / emu:start handlers run end to end. ──────
const events: string[] = [];
const starts: BootToken[] = [];
let startMode: "hang" | "resolve" = "hang";
const EP = { host: "localhost", port: 6080, wsPath: "/" };
const fakeDriver = new Proxy({
  start: (_id: string, token: BootToken) => {
    starts.push(token);
    events.push(`driver.start#${starts.length}`);
    if (startMode === "resolve") return Promise.resolve(EP);
    return new Promise((_res, rej) => {
      const iv = setInterval(() => {
        if (token.cancelled) { clearInterval(iv); events.push(`boot#${starts.indexOf(token) + 1} aborted`); rej(new BootAborted()); }
      }, 5);
    });
  },
  stop: async () => { events.push("driver.stop"); },
}, {
  get(t, name: string) {
    if (name in t) return (t as Record<string, unknown>)[name];
    if (name === "then" || name === "reap" || name === "stopFast" || name === "createSnapshotAfterLive" || name === "streamLogs") return undefined;
    return async () => false;
  },
});
vi.mock("../../src/main/backend/createDriver.js", () => ({
  createDriver: async () => ({ driver: fakeDriver, kind: "fake" }),
}));
vi.mock("../../src/main/backend/winRuntime.js", async (orig) => ({
  ...(await orig<object>()),
  defaultCtx: async () => ({ userDataDir: "C:\\tmp\\ud", packaged: false }),
}));
let useImpl: () => Promise<unknown> = async () => ({ version: "4.44", source: "bundled", fullLauncher: true });
vi.mock("../../src/main/backend/sdkController.js", async (orig) => ({
  ...(await orig<object>()),
  listLocalSdks: async () => [{ version: "4.44", fullLauncher: true }],
  useSdk: async () => { events.push("useSdk start"); const r = await useImpl(); events.push("useSdk end"); return r; },
}));

let downloadInFlight = false;
vi.mock("../../src/main/backend/sdkDownload.js", async (orig) => ({
  ...(await orig<object>()),
  isDownloadInFlight: () => downloadInFlight,
}));

const main = { webContents: { mainFrame: { id: "main" }, send: () => {} } };
const me = { senderFrame: main.webContents.mainFrame, sender: { send: () => {} } };
const call = (ch: string, ...a: unknown[]): Promise<unknown> => handlers.get(ch)!(me, ...a);
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
};
/** Resolves/rejects into `events` under `label`, so ordering can be asserted. */
const track = (label: string, p: Promise<unknown>): Promise<unknown> =>
  p.then((v) => { events.push(`${label} resolved`); return v; }, (err) => {
    events.push(`${label} rejected ${err instanceof Error ? err.name : String(err)}`);
    throw err;
  });

async function setup(): Promise<void> {
  handlers.clear();
  const { registerIpc } = await import("../../src/main/ipc.js");
  registerIpc(() => main as never);
  await call("backend:init");
}

beforeEach(async () => {
  events.length = 0;
  starts.length = 0;
  startMode = "hang";
  downloadInFlight = false;
  useImpl = async () => ({ version: "4.44", source: "bundled", fullLauncher: true });
  // Leave nothing running from a previous test.
  if (handlers.has("emu:stop")) await call("emu:stop");
});

describe("sdk IPC sender guard", () => {
  it("every new SDK write handler rejects a non-main sender", async () => {
    const { registerIpc } = await import("../../src/main/ipc.js");
    registerIpc(() => main as never);
    const stranger = { senderFrame: { id: "other" } };
    for (const ch of ["sdk:download", "sdk:cancelDownload", "sdk:use", "sdk:remove"]) {
      const h = handlers.get(ch);
      expect(h, ch).toBeTypeOf("function");
      await expect(h!(stranger, "4.17"), ch).rejects.toThrow(/rejected sender/);
    }
  });

  it("sdk:list rejects a non-main sender too (spec §D: every handler checks it)", async () => {
    const { registerIpc } = await import("../../src/main/ipc.js");
    registerIpc(() => main as never);
    const stranger = { senderFrame: { id: "other" } };
    const h = handlers.get("sdk:list");
    expect(h).toBeTypeOf("function");
    await expect(h!(stranger)).rejects.toThrow(/rejected sender/);
  });
});

describe("sdk:install during a download", () => {
  it("is refused with a visible reason before the picker opens or anything is torn down", async () => {
    await setup();
    downloadInFlight = true;
    await expect(call("sdk:install", "file")).rejects.toThrow(
      "Install from file is available once the download finishes.",
    );
    expect(events).not.toContain("dialog");
    expect(events).not.toContain("driver.stop");
    downloadInFlight = false;
    await expect(call("sdk:install", "file")).resolves.toBeNull();
    expect(events).toContain("dialog");
  });
});

describe("sdk:use while a board is booting (Review Focus 3)", () => {
  it("cancels the boot, tears down before useSdk, rejects emu:start before sdk:use resolves, then one new start", async () => {
    await setup();
    const boot = track("emu:start", call("emu:start", "emery"));
    boot.catch(() => {});
    await until(() => starts.length === 1);
    const use = track("sdk:use", call("sdk:use", "4.44"));
    await expect(boot).rejects.toThrow(/BootAborted|boot aborted/);
    await use;

    expect(starts[0].cancelled).toBe(true);
    const at = (s: string): number => events.indexOf(s);
    expect(at("driver.stop")).toBeGreaterThan(-1);
    expect(at("boot#1 aborted")).toBeLessThan(at("useSdk start"));
    expect(at("driver.stop")).toBeLessThan(at("useSdk start"));
    expect(at("emu:start rejected BootAborted")).toBeLessThan(at("sdk:use resolved"));
    expect(starts.length).toBe(1); // sdk:use itself boots nothing

    // The renderer's relaunch after the use: exactly one new driver.start.
    const again = call("emu:start", "emery");
    again.catch(() => {});
    await until(() => starts.length === 2);
    await new Promise((r) => setTimeout(r, 30));
    expect(starts.length).toBe(2);
    await call("emu:stop");
    await expect(again).rejects.toThrow();
  });
});

describe("emu:start never runs two boots at once", () => {
  it("rejects a second emu:start while one is still in flight", async () => {
    await setup();
    const first = call("emu:start", "emery");
    first.catch(() => {});
    await until(() => starts.length === 1);
    await expect(call("emu:start", "emery")).rejects.toThrow(/already in progress/i);
    expect(starts.length).toBe(1);
    expect(starts[0].cancelled).toBe(false);
    await call("emu:stop");
    await expect(first).rejects.toThrow();
  });

  it("an emu:start that arrives while an SDK change runs waits for it, then boots once", async () => {
    await setup();
    let finishUse!: () => void;
    useImpl = () => new Promise((r) => { finishUse = () => r({ version: "4.33.1", source: "custom", fullLauncher: false }); });
    const use = call("sdk:use", "4.33.1");
    await until(() => events.includes("useSdk start"));
    startMode = "resolve";
    const launch = track("emu:start", call("emu:start", "emery"));
    await new Promise((r) => setTimeout(r, 30));
    expect(starts.length).toBe(0); // not while the SDK is being swapped
    finishUse();
    await use;
    await launch;
    expect(starts.length).toBe(1);
    expect(events.indexOf("useSdk end")).toBeLessThan(events.indexOf("driver.start#1"));
    await call("emu:stop");
  });

  it("a stop during that wait cancels the waiting emu:start (no orphan boot after a Force close)", async () => {
    await setup();
    let finishUse!: () => void;
    useImpl = () => new Promise((r) => { finishUse = () => r({ version: "4.33.1", source: "custom", fullLauncher: false }); });
    const use = call("sdk:use", "4.33.1");
    await until(() => events.includes("useSdk start"));
    const launch = call("emu:start", "emery");
    launch.catch(() => {});
    await new Promise((r) => setTimeout(r, 10));
    await call("emu:abort");
    await call("emu:stop");
    finishUse();
    await use;
    await expect(launch).rejects.toThrow(/BootAborted|aborted|superseded/i);
    expect(starts.length).toBe(0);
  });

  it("a cold boot cancels the previous boot's token", async () => {
    await setup();
    startMode = "resolve";
    await call("emu:start", "emery");
    expect(starts.length).toBe(1);
    await call("emu:start", "emery");
    expect(starts.length).toBe(2);
    expect(starts[0].cancelled).toBe(true);
    expect(starts[1].cancelled).toBe(false);
    await call("emu:stop");
  });
});
