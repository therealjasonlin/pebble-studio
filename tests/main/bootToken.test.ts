import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceBootToken } from "../../src/main/bootToken.js";

describe("loaded:clear boot tokens", () => {
  it("second clear cancels the first", () => {
    const first = replaceBootToken(null);
    expect(first.cancelled).toBe(false);
    const second = replaceBootToken(first);
    expect(first.cancelled).toBe(true);
    expect(second.cancelled).toBe(false);
    expect(second).not.toBe(first);
  });

  it("loaded:clear swaps the token before it stops the board", () => {
    const src = readFileSync(join(__dirname, "../../src/main/ipc.ts"), "utf8");
    const at = src.indexOf('ipcMain.handle("loaded:clear",');
    const body = src.slice(at, src.indexOf("ipcMain.", at + 10));
    const swap = body.indexOf("currentBootToken = replaceBootToken(currentBootToken)");
    expect(swap).toBeGreaterThan(-1);
    expect(swap).toBeLessThan(body.indexOf("driver!.stop()"));
    expect(body).toMatch(/const clearToken = currentBootToken;/);
  });
});
