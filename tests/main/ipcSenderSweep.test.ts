import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Source sweep: every ipcMain.handle / ipcMain.on callback must call
 * assertMainSender before anything else. Config-page windows carry no preload,
 * so no channel is legitimately invoked from a non-main window -> no exemptions.
 */
const EXEMPT: Record<string, string> = {};

const dir = join(__dirname, "../../src/main");
const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
const REG = /ipcMain\.(?:handle|on)\(\s*"([^"]+)"\s*,/g;
// the callback prologue up to the opening brace of its body (no statements before the check)
const PROLOGUE = /^\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]*?)?=>\s*\{\s*$/;

describe("ipc sender sweep", () => {
  it("every ipc channel asserts the main sender", () => {
    const bad: string[] = [];
    let count = 0;
    for (const f of files) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const m of src.matchAll(REG)) {
        count++;
        const channel = m[1];
        if (EXEMPT[channel]) continue;
        const rest = src.slice(m.index! + m[0].length);
        const at = rest.indexOf("assertMainSender(");
        const head = at === -1 ? "" : rest.slice(0, at);
        if (at === -1 || head.includes("ipcMain.") || !PROLOGUE.test(head)) bad.push(`${f}: ${channel}`);
      }
    }
    expect(count).toBeGreaterThan(60);
    expect(bad).toEqual([]);
  });

  it("the sweep covers the v3.5.0 real-phone channels", () => {
    const channels = new Set<string>();
    for (const f of files) {
      for (const m of readFileSync(join(dir, f), "utf8").matchAll(REG)) channels.add(m[1]);
    }
    for (const c of ["phone:status", "phone:connectUsb", "phone:disconnect", "phone:pickAdb"]) {
      expect(channels.has(c), c).toBe(true);
    }
  });
});
