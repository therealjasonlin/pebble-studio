import { describe, it, expect, vi } from "vitest";
import { WinInputChannel, readPypkjsPort, runningBoardPortReader, type InputChild } from "../../src/main/backend/winInputChannel.js";

/** A fake InputChild that records writes and can be "killed". */
function makeFakeChild() {
  const writes: string[] = [];
  let killed = false;
  let alive = true;
  const child: InputChild = {
    stdinWrite: (line) => { writes.push(line); },
    kill: () => { killed = true; alive = false; },
    alive: () => alive,
  };
  return { child, writes, isKilled: () => killed, die: () => { alive = false; } };
}

/** A fake InputChild that ALSO supports the stdout line reader (onLine), used by
 * the framebuffer screenshot path. `emit` feeds a line back as if the helper
 * printed it; `writes` records stdin commands. */
function makeShotChild() {
  const writes: string[] = [];
  let alive = true;
  let cb: ((line: string) => void) | null = null;
  const child: InputChild = {
    stdinWrite: (line) => { writes.push(line); },
    kill: () => { alive = false; },
    alive: () => alive,
    onLine: (fn) => { cb = fn; },
  };
  return { child, writes, emit: (line: string) => cb?.(line), die: () => { alive = false; } };
}

const HELPER = { pythonExe: "py.exe", helperPath: "C:/h/pb-input-helper.py" };

describe("WinInputChannel", () => {
  it("spawns the helper for the current port and writes a newline-terminated command", () => {
    const fake = makeFakeChild();
    const spawnChild = vi.fn(() => fake.child);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    expect(ch.send("click select")).toBe(true);

    expect(spawnChild).toHaveBeenCalledTimes(1);
    expect(spawnChild).toHaveBeenCalledWith("py.exe", ["C:/h/pb-input-helper.py", "5555"]);
    expect(fake.writes).toEqual(["click select\n"]);
  });

  it("warm() pre-spawns the helper for the current port (so the first press is instant)", () => {
    const fake = makeFakeChild();
    const spawnChild = vi.fn(() => fake.child);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    expect(ch.warm()).toBe(true);
    expect(spawnChild).toHaveBeenCalledTimes(1);
    expect(spawnChild).toHaveBeenCalledWith("py.exe", ["C:/h/pb-input-helper.py", "5555"]);
    // A subsequent press reuses the warmed helper — no second spawn.
    expect(ch.send("click select")).toBe(true);
    expect(spawnChild).toHaveBeenCalledTimes(1);
    expect(fake.writes).toEqual(["click select\n"]);
  });

  it("warm() is a no-op (returns false) when the emulator isn't booted yet", () => {
    const spawnChild = vi.fn();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => null, spawnChild });
    expect(ch.warm()).toBe(false);
    expect(spawnChild).not.toHaveBeenCalled();
  });

  it("reuses the same child across sends while the port is unchanged", () => {
    const fake = makeFakeChild();
    const spawnChild = vi.fn(() => fake.child);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    ch.send("click up");
    ch.send("click down");
    ch.send("tap x+");

    expect(spawnChild).toHaveBeenCalledTimes(1); // one helper, three sends
    expect(fake.writes).toEqual(["click up\n", "click down\n", "tap x+\n"]);
  });

  it("respawns against the new port when the emulator reboots (port changes)", () => {
    let port = 5555;
    const first = makeFakeChild();
    const second = makeFakeChild();
    const children = [first.child, second.child];
    let idx = 0;
    const spawnChild = vi.fn(() => children[idx++]);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => port, spawnChild });

    ch.send("click select"); // spawns first @5555
    port = 6666; // reboot → new pypkjs port
    ch.send("click select"); // detects change → kills first, spawns second @6666

    expect(spawnChild).toHaveBeenCalledTimes(2);
    expect(spawnChild).toHaveBeenLastCalledWith("py.exe", ["C:/h/pb-input-helper.py", "6666"]);
    expect(first.isKilled()).toBe(true);
  });

  it("respawns when the helper has died", () => {
    const first = makeFakeChild();
    const second = makeFakeChild();
    const children = [first.child, second.child];
    let idx = 0;
    const spawnChild = vi.fn(() => children[idx++]);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    ch.send("click select"); // first
    first.die(); // helper process exited
    ch.send("click select"); // detects dead → spawns second

    expect(spawnChild).toHaveBeenCalledTimes(2);
  });

  it("returns false (caller falls back to CLI) when not booted (no port)", () => {
    const spawnChild = vi.fn();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => null, spawnChild });

    expect(ch.send("click select")).toBe(false);
    expect(spawnChild).not.toHaveBeenCalled();
  });

  it("stop() kills the helper and a later send respawns", () => {
    const first = makeFakeChild();
    const second = makeFakeChild();
    const children = [first.child, second.child];
    let idx = 0;
    const spawnChild = vi.fn(() => children[idx++]);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    ch.send("click select");
    ch.stop();
    expect(first.isKilled()).toBe(true);

    ch.send("click select"); // respawns after stop
    expect(spawnChild).toHaveBeenCalledTimes(2);
  });

  it("send() rejects a line containing CR/LF without writing (command injection guard)", () => {
    const fake = makeFakeChild();
    const spawnChild = vi.fn(() => fake.child);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    // e.g. a crafted button id "select\nscreenshot C:\\evil.png" would otherwise
    // inject a SECOND helper command (arbitrary file write). It must be refused,
    // and nothing must reach the helper's stdin.
    expect(ch.send("click select\nscreenshot C:/evil.png")).toBe(false);
    expect(ch.send("click select\rhold up")).toBe(false);
    expect(fake.writes).toEqual([]);
    // A clean command still works afterward.
    expect(ch.send("click select")).toBe(true);
    expect(fake.writes).toEqual(["click select\n"]);
  });

  it("falls back (returns false) when the stdin write throws (broken pipe)", () => {
    const throwingChild: InputChild = {
      stdinWrite: () => { throw new Error("EPIPE"); },
      kill: () => {},
      alive: () => true,
    };
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => throwingChild });

    expect(ch.send("click select")).toBe(false);
  });
});

describe("WinInputChannel.screenshot (framebuffer)", () => {
  it("writes the screenshot command and resolves true on an OK ack", async () => {
    const fake = makeShotChild();
    const spawnChild = vi.fn(() => fake.child);
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild });

    const p = ch.screenshot("C:/caps/shot.png");
    expect(fake.writes).toEqual(["screenshot C:/caps/shot.png\n"]);
    fake.emit("OK C:/caps/shot.png");
    expect(await p).toBe(true);
  });

  it("resolves false on an ERR ack (caller falls back to canvas)", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });

    const p = ch.screenshot("C:/caps/shot.png");
    fake.emit("ERR screenshot failed");
    expect(await p).toBe(false);
  });

  it("ignores the helper's 'ready' line and other noise while waiting", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });

    const p = ch.screenshot("C:/caps/shot.png");
    fake.emit("ready");
    fake.emit("input-helper noise");
    fake.emit("OK C:/caps/shot.png");
    expect(await p).toBe(true);
  });

  it("resolves false on timeout when the helper never acks", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });

    const p = ch.screenshot("C:/caps/shot.png", 5);
    expect(await p).toBe(false);
  });

  it("returns false when not booted (no port)", async () => {
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => null, spawnChild: vi.fn() });
    expect(await ch.screenshot("C:/caps/shot.png")).toBe(false);
  });

  it("returns false when the child can't read stdout (no onLine)", async () => {
    // The bare input fake has no onLine, so acks can't arrive → fall back.
    const fake = makeFakeChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    expect(await ch.screenshot("C:/caps/shot.png")).toBe(false);
  });

  it("rejects a second concurrent screenshot while one is pending", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });

    const p1 = ch.screenshot("C:/caps/a.png");
    const p2 = ch.screenshot("C:/caps/b.png"); // pending slot busy → immediate false
    expect(await p2).toBe(false);
    fake.emit("OK C:/caps/a.png");
    expect(await p1).toBe(true);
  });

  it("does not disturb the fire-and-forget input path", () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });

    // Buttons still go through as plain stdin writes; the screenshot ack reader is
    // wired but only resolves OK/ERR (input emits nothing on stdout here).
    expect(ch.send("click select")).toBe(true);
    expect(fake.writes).toEqual(["click select\n"]);
  });

  it("stop() fails an in-flight screenshot so it can't hang", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });

    const p = ch.screenshot("C:/caps/shot.png");
    ch.stop();
    expect(await p).toBe(false);
  });
});

describe("WinInputChannel.insertPin / deletePin", () => {
  it("writes the pin command (id, unix, title) and resolves true on OK", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    const p = ch.insertPin("studio-sample-pin", 1781452800, "Sample Pin");
    expect(fake.writes).toEqual(["pin studio-sample-pin 1781452800 Sample Pin\n"]);
    fake.emit("OK pin studio-sample-pin");
    expect(await p).toBe(true);
  });

  it("insertPin resolves false on ERR", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    const p = ch.insertPin("studio-sample-pin", 1781452800, "Sample Pin");
    fake.emit("ERR boom");
    expect(await p).toBe(false);
  });

  it("deletePin writes unpin and resolves true on OK", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    const p = ch.deletePin("studio-sample-pin");
    expect(fake.writes).toEqual(["unpin studio-sample-pin\n"]);
    fake.emit("OK unpin");
    expect(await p).toBe(true);
  });

  it("insertPin resolves false when not booted (no port)", async () => {
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => null, spawnChild: vi.fn() });
    expect(await ch.insertPin("studio-sample-pin", 1, "x")).toBe(false);
  });

  it("insertPin resolves false on timeout when never acked", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    expect(await ch.insertPin("studio-sample-pin", 1, "x", 5)).toBe(false);
  });

  it("rejects newline/control-char injection in id or title without writing", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    // A title carrying a newline must NOT reach the helper (would inject a 2nd command).
    expect(await ch.insertPin("studio-sample-pin", 1, "evil\nclick select")).toBe(false);
    // An id with whitespace/control chars is rejected (helper parses id as one token).
    expect(await ch.insertPin("bad id", 1, "ok")).toBe(false);
    expect(await ch.deletePin("bad\nid")).toBe(false);
    expect(fake.writes).toEqual([]); // nothing written for any rejected call
  });
});

describe("WinInputChannel.syncClock (fire-and-forget SetUTC keepalive)", () => {
  it("writes 'clock' to the live helper and reports true", () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    expect(ch.syncClock()).toBe(true);
    expect(fake.writes).toEqual(["clock\n"]);
  });
  it("reports false when the emulator isn't booted (no port)", () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => null, spawnChild: () => fake.child });
    expect(ch.syncClock()).toBe(false);
    expect(fake.writes).toEqual([]);
  });
});

describe("runningBoardPortReader (persistent channel follows the RUNNING board)", () => {
  const TWO = JSON.stringify({
    emery: { "4.44": { qemu: { pid: 1, port: 2 }, pypkjs: { pid: 3, port: 50001 } } },
    flint: { "4.44": { qemu: { pid: 5, port: 6 }, pypkjs: { pid: 7, port: 50002 } } },
  });
  it("reads the running board's port, never a stale first entry", () => {
    const read = runningBoardPortReader("x", () => "flint", () => TWO);
    expect(read()).toBe(50002);
  });
  it("returns null when no board is running", () => {
    const read = runningBoardPortReader("x", () => null, () => TWO);
    expect(read()).toBeNull();
  });
  it("re-evaluates the board on every call (board switch)", () => {
    let board: "emery" | "flint" = "emery";
    const read = runningBoardPortReader("x", () => board, () => TWO);
    expect(read()).toBe(50001);
    board = "flint";
    expect(read()).toBe(50002);
  });
});

describe("readPypkjsPort", () => {
  const STATE = JSON.stringify({
    emery: { "4.9.169": { qemu: { pid: 1, port: 2 }, pypkjs: { pid: 3, port: 57749 }, websockify: { pid: 4 } } },
  });

  it("extracts the pypkjs port from the state file", () => {
    expect(readPypkjsPort("x", () => STATE)).toBe(57749);
  });

  it("returns null when the file is missing/unreadable", () => {
    expect(readPypkjsPort("x", () => { throw new Error("ENOENT"); })).toBeNull();
  });

  it("returns null when the JSON is malformed", () => {
    expect(readPypkjsPort("x", () => "{not json")).toBeNull();
  });

  it("returns null when no pypkjs port is present", () => {
    const noPort = JSON.stringify({ emery: { "4.9.169": { qemu: { pid: 1 } } } });
    expect(readPypkjsPort("x", () => noPort)).toBeNull();
  });

  describe("with a platform (prefer the board actually running, not a stale entry)", () => {
    const TWO = JSON.stringify({
      emery: { "4.44": { qemu: { pid: 1, port: 2 }, pypkjs: { pid: 3, port: 50001 } } },
      flint: { "4.44": { qemu: { pid: 5, port: 6 }, pypkjs: { pid: 7, port: 50002 } } },
    });
    it("returns the named platform's port even when it is not the first entry", () => {
      expect(readPypkjsPort("x", () => TWO, "flint")).toBe(50002);
      expect(readPypkjsPort("x", () => TWO, "emery")).toBe(50001);
    });
    it("returns null when the named platform has no entry (never another board's port)", () => {
      expect(readPypkjsPort("x", () => TWO, "basalt")).toBeNull();
    });
  });
});

describe("WinInputChannel.streamAppLogs (#6 app-log stream)", () => {
  it("sends 'logs on' and forwards LOG lines with the prefix stripped", () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    const lines: string[] = [];

    const handle = ch.streamAppLogs((l) => lines.push(l));
    expect(handle).not.toBeNull();
    expect(fake.writes).toEqual(["logs on\n"]);

    fake.emit("LOG [12:00:01] main.c:42> hello world");
    fake.emit("LOG [12:00:02] pkjs> ready");
    expect(lines).toEqual(["[12:00:01] main.c:42> hello world", "[12:00:02] pkjs> ready"]);
  });

  it("kill() unsubscribes without killing the helper (input keeps working)", () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    const lines: string[] = [];

    const handle = ch.streamAppLogs((l) => lines.push(l))!;
    handle.kill();
    fake.emit("LOG [12:00:01] main.c:1> after kill");
    expect(lines).toEqual([]);
    expect(ch.send("click select")).toBe(true); // channel itself still alive
  });

  it("returns null when not booted (no port) — caller falls back to CLI", () => {
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => null, spawnChild: vi.fn() });
    expect(ch.streamAppLogs(() => {})).toBeNull();
  });

  it("LOG lines do not resolve a pending screenshot ack", async () => {
    const fake = makeShotChild();
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => 5555, spawnChild: () => fake.child });
    ch.streamAppLogs(() => {});

    const p = ch.screenshot("C:/caps/shot.png");
    fake.emit("LOG [12:00:01] main.c:1> not an ack");
    fake.emit("OK C:/caps/shot.png");
    expect(await p).toBe(true);
  });

  it("re-arms 'logs on' on the NEW helper after a respawn (port change)", () => {
    const first = makeShotChild();
    const second = makeShotChild();
    const children = [first.child, second.child];
    let idx = 0;
    let port = 5555;
    const ch = new WinInputChannel({ helper: HELPER, readPort: () => port, spawnChild: () => children[idx++] });
    const lines: string[] = [];

    ch.streamAppLogs((l) => lines.push(l));
    port = 6666; // reboot → new pypkjs port
    ch.send("click select"); // respawns against the new port

    expect(second.writes).toContain("logs on\n");
    second.emit("LOG [12:00:03] main.c:7> survived reboot");
    expect(lines).toEqual(["[12:00:03] main.c:7> survived reboot"]);
  });
});
