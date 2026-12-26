import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeInflight } from "../../src/main/inflight.js";

const deferred = () => { let resolve!: () => void; const p = new Promise<void>((r) => { resolve = r; }); return { p, resolve }; };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe("makeInflight", () => {
  it("idle() waits for every overlapping run, the older one included", async () => {
    const t = makeInflight();
    const a = deferred(); const b = deferred();
    void t.run(() => a.p); // older teardown, still re-sweeping
    void t.run(() => b.p); // newer teardown
    let idle = false;
    void t.idle().then(() => { idle = true; });
    b.resolve(); await flush();
    expect(idle).toBe(false); // the newer one finishing first is not enough
    a.resolve(); await flush();
    expect(idle).toBe(true);
    expect(t.busy()).toBe(false);
  });
  it("a failed run still counts as finished", async () => {
    const t = makeInflight();
    await t.run(() => Promise.reject(new Error("x"))).catch(() => {});
    await t.idle();
    expect(t.busy()).toBe(false);
  });
});

// Wiring (security/bug round A1 + C2): structural checks on ipc.ts, like bootToken.test.ts.
describe("ipc.ts lifecycle serialization", () => {
  const src = readFileSync(join(__dirname, "../../src/main/ipc.ts"), "utf8");
  const handler = (name: string) => { const at = src.indexOf(`ipcMain.handle("${name}",`); return src.slice(at, src.indexOf("ipcMain.handle(", at + 10)); };
  it("emu:start waits for in-flight teardowns before it boots", () => {
    const body = handler("emu:start");
    expect(body).toMatch(/await teardowns\.idle\(\)/);
    expect(body.indexOf("await teardowns.idle()")).toBeLessThan(body.indexOf("startEmu("));
  });
  it("teardown awaits the boot that was in flight when it began", () => {
    const at = src.indexOf("const teardownEmulator = ");
    const body = src.slice(at, src.indexOf("\n  };", at));
    expect(body.indexOf("const bootAtEntry = currentBootPromise")).toBeGreaterThan(-1);
    expect(body.indexOf("const bootAtEntry = currentBootPromise")).toBeLessThan(body.indexOf("driver?.stop()"));
    expect(body).toMatch(/await bootAtEntry/);
  });
  it("loaded:clear joins the one-boot-at-a-time guard and stops at a cancel", () => {
    const body = handler("loaded:clear");
    expect(body).toMatch(/currentStartPromise/);
    expect(body).toMatch(/await teardowns\.idle\(\)/);
    expect(body).toMatch(/quitting/);
    const cancel = body.lastIndexOf("clearToken.cancelled) return");
    expect(cancel).toBeGreaterThan(-1);
    expect(cancel).toBeLessThan(body.indexOf("emuLive = true"));
  });
  it("startEmu's cold boot bails when a stop landed during its awaits (warm cancel)", () => {
    const at = src.indexOf("const startEmu = async");
    const body = src.slice(at, src.indexOf("\n  };", at));
    const entry = body.indexOf("const gen = teardownGen");
    expect(entry).toBeGreaterThan(-1);
    const cold = body.indexOf("const token: BootToken = { cancelled: false }");
    const check = body.lastIndexOf("gen !== teardownGen", cold);
    expect(check).toBeGreaterThan(body.indexOf("await warmStandby.cancel()"));
    expect(check).toBeLessThan(cold);
  });
  it("every in-handler reboot is a tracked boot that a stop issued first wins over", () => {
    // clear, sim:set restart, install bridge recovery
    const starts = [...src.matchAll(/trackBoot\((?:driver!|requireDriver\(\))\.start\(/g)].length;
    expect(starts).toBeGreaterThanOrEqual(3);
    expect(src).not.toMatch(/await driver!\.start\(currentPlatform!, token\)/);
    expect(src).not.toMatch(/await requireDriver\(\)\.start\(platform, token\)/);
    for (const anchor of ["start: async () => {", "const recoverBridge = platform"]) {
      const at = src.indexOf(anchor);
      const seg = src.slice(at, src.indexOf("trackBoot(", at));
      expect(seg, anchor).toMatch(/gen !== teardownGen/);
    }
  });
  it("Launch waits out a clear a Stop already superseded instead of refusing it (review minor 6)", () => {
    const clear = src.slice(src.indexOf('ipcMain.handle("loaded:clear"'), src.indexOf("const clearAndReboot"));
    expect(clear).toMatch(/currentClearGen = gen/);
    const start = src.slice(src.indexOf('ipcMain.handle("emu:start"'), src.indexOf('ipcMain.handle("emu:abort"'));
    const wait = start.indexOf("currentClearGen !== teardownGen");
    expect(wait).toBeGreaterThan(-1);
    expect(wait).toBeLessThan(start.indexOf("A boot is already in progress."));
  });
  it("install bridge recovery tells the renderer it rebooted, so the screen reconnects (C4)", () => {
    const at = src.indexOf("const recoverBridge = platform");
    const body = src.slice(at, src.indexOf("await queueInstall(", at));
    const begin = body.indexOf('notifyBackendReboot({ phase: "begin", platform })');
    const ok = body.indexOf('notifyBackendReboot({ phase: "end", platform, ok: true })');
    const fail = body.indexOf('notifyBackendReboot({ phase: "end", platform, ok: false })');
    expect(begin).toBeGreaterThan(-1);
    expect(begin).toBeLessThan(body.indexOf("requireDriver().stop()"));
    expect(ok).toBeGreaterThan(body.indexOf("emuLive = true"));
    expect(fail).toBeGreaterThan(-1);
    // A failed restart leaves a dead stack behind a live-looking screen: say so.
    expect(body.slice(fail)).toMatch(/emu:bridge-dead/);
  });
});
