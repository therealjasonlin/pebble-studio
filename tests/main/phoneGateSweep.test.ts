import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Source sweep: every feature that talks to Studio's built-in phone must refuse
 * (pausedGuard / phonePaused) while a real phone is connected.
 */
const src = readFileSync(join(__dirname, "../../src/main/ipc.ts"), "utf8");

/** The handler body: from the registration to the next ipcMain registration. */
function handlerBody(channel: string): string {
  const at = src.indexOf(`ipcMain.handle("${channel}",`);
  if (at === -1) return "";
  const next = src.indexOf("ipcMain.", at + 10);
  return src.slice(at, next === -1 ? undefined : next);
}

const GATED = [
  "emu:install", "lib:installAll", "plugins:install", "fixtures:saveForm", "fixtures:saveAll",
  "clay:openConfigPage", "plugins:openSettings", "clay:phonesimPort", "clay:openWindow",
  "mic:start", "music:setEnabled",
];

describe("phone pause gate sweep", () => {
  it.each(GATED)("%s is gated while a real phone is connected", (channel) => {
    const body = handlerBody(channel);
    expect(body, `${channel} not registered`).not.toBe("");
    expect(/pausedGuard\(phoneLink\)|phonePaused\(phoneLink\)/.test(body)).toBe(true);
  });

  it("queued installs re-check the pause inside the queue", () => {
    for (const channel of ["emu:install", "lib:installAll"]) {
      expect(handlerBody(channel)).toMatch(/queueInstall\(\(\) => \{\s*pausedGuard\(phoneLink\);/);
    }
    // plugins:install queues through the plugin controller's install dep.
    expect(src).toMatch(/install: \(p\) => queueInstall\(\(\) => \{\s*pausedGuard\(phoneLink\);/);
  });

  it("every board stop marks the board dead before the phone link tears down", () => {
    // onDisconnected → music.onLive() reads emuLive: it must already be false, or the
    // PC-music helper restarts against the pypkjs that is going down.
    const lines = src.split(/\r?\n/);
    const bad: number[] = [];
    let count = 0;
    lines.forEach((l, i) => {
      if (!l.includes("void phoneLink.onBoardStopped()")) return;
      const before = lines.slice(Math.max(0, i - 8), i).join("\n");
      if (!before.includes("emuLive = false;")) bad.push(i + 1);
      count++;
    });
    expect(count).toBeGreaterThanOrEqual(5); // teardown, board switch, loaded:clear, sim:set stop, install recovery
    expect(bad).toEqual([]);
  });
});
