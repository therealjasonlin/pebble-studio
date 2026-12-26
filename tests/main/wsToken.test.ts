import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initWsToken, WS_TOKEN_ENV } from "../../src/main/wsToken.js";

// Patch 22: a browser page reaching the emulator's websockets needs Studio's origin AND
// this per-launch secret, which only Studio's renderer is given.
describe("per-launch websocket token", () => {
  it("is a fresh 48-hex secret each launch, exported to the emulator's environment", () => {
    const env: Record<string, string | undefined> = {};
    const a = initWsToken(env);
    expect(a).toMatch(/^[0-9a-f]{48}$/);
    expect(env[WS_TOKEN_ENV]).toBe(a);
    expect(WS_TOKEN_ENV).toBe("PEBBLE_STUDIO_WS_TOKEN");
    expect(initWsToken({})).not.toBe(a);
  });
  it("ipc sets it before any handler runs and hands it to the main window only", () => {
    const src = readFileSync(join(__dirname, "../../src/main/ipc.ts"), "utf8");
    const reg = src.indexOf("export function registerIpc(");
    const init = src.indexOf("initWsToken()", reg);
    expect(init).toBeGreaterThan(reg);
    expect(init).toBeLessThan(src.indexOf("ipcMain.handle(", reg));
    const h = src.indexOf('ipcMain.handle("emu:wsToken"');
    expect(h).toBeGreaterThan(-1);
    expect(src.slice(h, h + 200)).toMatch(/assertMainSender\(e\)/);
  });
});
