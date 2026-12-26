import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { makeWinBootDeps, tasklistPids, isPidAlive } from "../../src/main/backend/winBootDeps.js";

/** Minimal stand-in for a spawned child process (stdout + close/error + kill). */
function fakeChild() {
  const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; kill: () => void };
  child.stdout = new EventEmitter();
  child.kill = () => {};
  return child;
}

function deps(over = {}) {
  const run = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
  const readFile = vi.fn(async () => "");
  const detachSpawn = vi.fn(async () => {});
  // Inject safe spies so tests NEVER call the real process.kill / tasklist.
  const killPid = vi.fn(async (_pid: number) => {});
  const pidsByImage = vi.fn(async (_image: string) => [] as number[]);
  // Default: every state-file pid resolves to one of OUR images (verified), so the
  // legacy tests that expect state pids to be killed keep passing. The identity
  // regression tests below override this to return a NON-ours image.
  const imageOfPid = vi.fn(async (_pid: number) => "qemu-pebble.exe");
  return { run, readFile, detachSpawn, killPid, pidsByImage, imageOfPid, ...over };
}

describe("makeWinBootDeps", () => {
  it("bootControl detach-spawns bare pebble (PATH default) with no extra env", async () => {
    const d = deps();
    const b = makeWinBootDeps(d);
    await b.bootControl("basalt");
    expect(d.detachSpawn).toHaveBeenCalledWith("pebble", ["emu-control", "--emulator", "basalt", "--vnc"], undefined);
  });

  it("bootControl routes through the injected bundled-pebble builder, threading its env to the detached spawn", async () => {
    const pebble = (args: string[]) => ({
      cmd: "C:\\py\\python.exe",
      args: ["-c", "from pebble_tool import run_tool; run_tool()", ...args],
      env: { PEBBLE_QEMU_PATH: "C:\\q\\qemu-pebble.exe", XDG_DATA_HOME: "C:\\data\\pebble-data" },
    });
    const d = deps({ pebble });
    const b = makeWinBootDeps(d);
    await b.bootControl("emery");
    expect(d.detachSpawn).toHaveBeenCalledWith(
      "C:\\py\\python.exe",
      ["-c", "from pebble_tool import run_tool; run_tool()", "emu-control", "--emulator", "emery", "--vnc"],
      { PEBBLE_QEMU_PATH: "C:\\q\\qemu-pebble.exe", XDG_DATA_HOME: "C:\\data\\pebble-data" },
    );
  });

  it("wipe routes through the injected bundled-pebble builder with its env", async () => {
    const calls: { cmd: string; args: string[]; env?: Record<string, string> }[] = [];
    const pebble = (args: string[]) => ({
      cmd: "C:\\py\\python.exe",
      args: ["-c", "from pebble_tool import run_tool; run_tool()", ...args],
      env: { XDG_DATA_HOME: "C:\\data\\pebble-data" },
    });
    const d = deps({
      pebble,
      run: vi.fn(async (cmd: string, args: string[], env?: Record<string, string>) => { calls.push({ cmd, args, env }); return { code: 0, stdout: "", stderr: "" }; }),
    });
    const b = makeWinBootDeps(d);
    await b.wipe!();
    const wipeCall = calls.find((c) => c.args.includes("wipe"));
    expect(wipeCall?.cmd).toBe("C:\\py\\python.exe");
    expect(wipeCall?.env).toEqual({ XDG_DATA_HOME: "C:\\data\\pebble-data" });
  });

  it("diagnose reports qemuAlive from the bounded image enumeration (not the unbounded runner)", async () => {
    const d = deps({
      // Liveness now comes from pidsByImage (bounded), NOT run("tasklist", …).
      pidsByImage: vi.fn(async (img: string) => (img === "qemu-pebble.exe" ? [999] : [])),
      readFile: vi.fn(async () => JSON.stringify({ basalt: { "4.9": { qemu: { pid: 999 } } } })),
      portOpen: vi.fn(async () => false),
    });
    const b = makeWinBootDeps(d);
    const probe = await b.diagnose();
    expect(probe.qemuAlive).toBe(true);
    expect(probe.stateFile).toBe(true);
    // The unbounded runner is NOT used for the liveness probe (no tasklist spawn).
    expect(d.run.mock.calls.some(([cmd]: [string]) => cmd === "tasklist")).toBe(false);
  });

  it("waitForEmuInfo resolves once the state file has a live pid for the platform", async () => {
    const d = deps({ readFile: vi.fn(async () => JSON.stringify({ basalt: { "4.9": { qemu: { pid: 42 } } } })) });
    const b = makeWinBootDeps(d);
    await expect(b.waitForEmuInfo("basalt", 1000)).resolves.toBeUndefined();
  });

  it("killAll kills image-enumerated pids DIRECTLY (no taskkill) and removes the state file", async () => {
    const d = deps({
      pidsByImage: vi.fn(async (img: string) =>
        img === "qemu-pebble.exe" ? [72480] : img === "PebbleStudioEmu.exe" ? [14952] : []),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => false),
    });
    const b = makeWinBootDeps(d);
    await b.killAll();
    expect(d.killPid).toHaveBeenCalledWith(72480);
    expect(d.killPid).toHaveBeenCalledWith(14952);
    // The /T tree-walk that timed out under load is GONE: no taskkill is spawned.
    expect(d.run.mock.calls.some(([cmd]: [string]) => cmd === "taskkill")).toBe(false);
    expect(d.rm).toHaveBeenCalled();
  });

  it("waitForEmuInfo throws on timeout when the state file never has a live pid", async () => {
    const b = makeWinBootDeps(deps({ readFile: vi.fn(async () => "") }));
    await expect(b.waitForEmuInfo("basalt", 1)).rejects.toThrow(/timeout/i);
  });

  it("waitForEmuInfo aborts promptly when the token is cancelled", async () => {
    const token = { cancelled: true };
    const b = makeWinBootDeps(deps({ readFile: vi.fn(async () => "") }));
    await expect(b.waitForEmuInfo("basalt", 10_000, token)).rejects.toThrow(/abort/i);
  });

  it("waitForPort rejects on timeout when the port never opens", async () => {
    const b = makeWinBootDeps(deps({ portOpen: vi.fn(async () => false) }));
    await expect(b.waitForPort("127.0.0.1", 5901, 1)).rejects.toThrow(/timeout/i);
  });

  it("diagnose reports qemuAlive=false for the 'No tasks' tasklist banner", async () => {
    const b = makeWinBootDeps(deps({
      run: vi.fn(async () => ({ code: 0, stdout: "INFO: No tasks are running which match the specified criteria.\r\n", stderr: "" })),
      readFile: vi.fn(async () => ""),
      portOpen: vi.fn(async () => false),
    }));
    const probe = await b.diagnose();
    expect(probe.qemuAlive).toBe(false);
    expect(probe.stateFile).toBe(false);
  });
});

describe("makeWinBootDeps killAll — process-leak fix", () => {
  // State file with qemu + pypkjs + websockify pids; the latter two run as
  // python.exe, so they MUST be killed by PID (an image kill would leak them).
  const stateJson = JSON.stringify({
    emery: {
      "4.9.169": {
        qemu: { pid: 1001, port: 63000, vnc: true },
        pypkjs: { pid: 1002, port: 63001 },
        websockify: { pid: 1003 },
      },
    },
  });

  it("force-kills every state-file pid AND every image pid directly (process.kill), then removes the state file", async () => {
    const d = deps({
      readFile: vi.fn(async () => stateJson),
      pidsByImage: vi.fn(async (img: string) =>
        img === "qemu-pebble.exe" ? [1001] : img === "PebbleStudioEmu.exe" ? [2001] : []),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => false),
    });
    const b = makeWinBootDeps(d);
    await b.killAll();

    // Every state-file pid (qemu/pypkjs/websockify) AND the image-enumerated
    // supervisor pid are killed via the direct TerminateProcess primitive.
    for (const pid of [1001, 1002, 1003, 2001]) {
      expect(d.killPid).toHaveBeenCalledWith(pid);
    }
    expect(d.rm).toHaveBeenCalled();
  });

  it("only enumerates OUR images (never python.exe, which would hit unrelated user Python)", async () => {
    const d = deps({
      readFile: vi.fn(async () => stateJson),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).killAll();
    const queried = d.pidsByImage.mock.calls.map(([img]: [string]) => img);
    expect(queried).not.toContain("python.exe");
    expect(queried).toEqual(expect.arrayContaining(["qemu-pebble.exe", "PebbleStudioEmu.exe"]));
  });

  it("re-sweeps while a port stays held past the post-kill grace, instead of silently giving up", async () => {
    // Ports stay busy through the whole 1000 ms post-kill grace window, then free —
    // so killAll must run the kill sweep MORE THAN ONCE (the old code killed once
    // and returned).
    vi.useFakeTimers();
    try {
      let held = true;
      const d = deps({
        readFile: vi.fn(async () => stateJson),
        rm: vi.fn(async () => {}),
        portOpen: vi.fn(async () => held),
      });
      const done = makeWinBootDeps(d).killAll();
      await vi.advanceTimersByTimeAsync(1100);
      held = false;
      await vi.advanceTimersByTimeAsync(500);
      await done;
      const killed1001 = d.killPid.mock.calls.filter(([p]: [number]) => p === 1001).length;
      expect(killed1001).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does NOT kill a stale state-file pid whose image is NOT ours (post-reboot pid reuse)", async () => {
    // The state file survives crashes AND reboots; Windows recycles pids, so 5555
    // may now belong to an unrelated same-user process. It must NEVER be killed.
    const staleState = JSON.stringify({ emery: { "4.9": { qemu: { pid: 5555 } } } });
    const rm = vi.fn(async () => {});
    const d = deps({
      readFile: vi.fn(async () => staleState),
      pidsByImage: vi.fn(async () => [] as number[]), // none of OUR images are running
      imageOfPid: vi.fn(async (_pid: number) => "notepad.exe"), // 5555 is a stranger
      rm,
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).killAll();
    expect(d.killPid).not.toHaveBeenCalledWith(5555);
    // ALL state pids failed verification → the stale file is dropped.
    expect(rm).toHaveBeenCalled();
  });

  it("keeps the state file (and kills nothing) when verification is INDETERMINATE — wedged tasklist", async () => {
    // imageOfPid → null means tasklist itself hung/errored: the pid may still be
    // a live orphan of ours. The old code treated this like "definitively not
    // ours" and dropped the state file — erasing the orphan's only record while
    // killing nothing. Now: don't kill (unverified), but DON'T forget either.
    const state = JSON.stringify({ emery: { "4.9": { pypkjs: { pid: 7001 } } } });
    const rm = vi.fn(async () => {});
    const d = deps({
      readFile: vi.fn(async () => state),
      pidsByImage: vi.fn(async () => [] as number[]), // enumeration also degraded
      imageOfPid: vi.fn(async (_pid: number) => null), // ← indeterminate
      rm,
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).killAll();
    expect(d.killPid).not.toHaveBeenCalledWith(7001); // unverified — never kill
    expect(rm).not.toHaveBeenCalled(); // the state file is the orphan's only record
  });

  it("startup reap also keeps the state file on an indeterminate sweep", async () => {
    const state = JSON.stringify({ emery: { "4.9": { qemu: { pid: 7002 } } } });
    const rm = vi.fn(async () => {});
    const d = deps({
      readFile: vi.fn(async () => state),
      pidsByImage: vi.fn(async () => [] as number[]),
      imageOfPid: vi.fn(async (_pid: number) => null),
      rm,
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).reap();
    expect(d.killPid).not.toHaveBeenCalledWith(7002);
    expect(rm).not.toHaveBeenCalled();
  });

  it("DOES kill a state-file pid whose image IS ours (verified)", async () => {
    const state = JSON.stringify({ emery: { "4.9": { pypkjs: { pid: 6001 } } } });
    const d = deps({
      readFile: vi.fn(async () => state),
      pidsByImage: vi.fn(async () => [] as number[]),
      imageOfPid: vi.fn(async (_pid: number) => "PebbleStudioEmu.exe"),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).killAll();
    expect(d.killPid).toHaveBeenCalledWith(6001);
  });

  it("nothing alive: no pebble kill spawn, the force-reap still clears the state file", async () => {
    // No state file, no images running, both ports free.
    const d = deps({
      readFile: vi.fn(async () => ""),
      pidsByImage: vi.fn(async () => [] as number[]),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).killAll();
    // Graceful kill (any argv containing "kill" through the runner) never spawned.
    expect(d.run.mock.calls.some(([, args]: [string, string[]]) => args?.includes("kill"))).toBe(false);
    // The unconditional force-reap still ran (state file cleared).
    expect(d.rm).toHaveBeenCalled();
  });

  it("still force-reaps (sweep + settle) when a port is occupied but no pids are found", async () => {
    // A foreign owner (e.g. WSL emulator) holds the port with none of OUR pids.
    // No graceful kill (never on Windows), but the reap sweep + settle still run.
    const d = deps({
      readFile: vi.fn(async () => ""),
      pidsByImage: vi.fn(async () => [] as number[]),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => true),
    });
    await makeWinBootDeps(d).killAll();
    expect(d.run.mock.calls.some(([, args]: [string, string[]]) => args?.includes("kill"))).toBe(false);
    expect(d.pidsByImage).toHaveBeenCalled(); // sweep enumerated our images
    expect(d.rm).toHaveBeenCalled();
  });
});

describe("tasklistPids — bounded process enumeration (tasklist can hang)", () => {
  it("resolves the parsed pids when the child closes with CSV output", async () => {
    const child = fakeChild();
    const p = tasklistPids("qemu-pebble.exe", { spawn: () => child, timeoutMs: 1000 });
    child.stdout.emit("data", Buffer.from(`"qemu-pebble.exe","1234","Console","1","10 K"\r\n`));
    child.emit("close", 0);
    expect(await p).toEqual([1234]);
  });

  it("resolves [] AND kills the child when tasklist hangs past the timeout", async () => {
    const child = fakeChild();
    const kill = vi.fn();
    child.kill = kill;
    // never emit "close" → only the timeout can settle it
    const p = tasklistPids("anything.exe", { spawn: () => child, timeoutMs: 10 });
    expect(await p).toEqual([]);
    expect(kill).toHaveBeenCalled();
  });

  it("resolves [] when the spawn errors (tasklist missing / failed)", async () => {
    const child = fakeChild();
    const p = tasklistPids("x.exe", { spawn: () => child, timeoutMs: 1000 });
    child.emit("error", new Error("ENOENT"));
    expect(await p).toEqual([]);
  });
});

describe("makeWinBootDeps reap — startup orphan reaper", () => {
  it("force-kills state + image pids directly and removes the state file", async () => {
    const d = deps({
      readFile: vi.fn(async () => JSON.stringify({ emery: { "4.9": { qemu: { pid: 1001 } } } })),
      pidsByImage: vi.fn(async (img: string) => (img === "qemu-pebble.exe" ? [72480] : [])),
      rm: vi.fn(async () => {}),
      portOpen: vi.fn(async () => false),
    });
    const b = makeWinBootDeps(d);
    await b.reap();
    expect(d.killPid).toHaveBeenCalledWith(1001);
    expect(d.killPid).toHaveBeenCalledWith(72480);
    expect(d.rm).toHaveBeenCalled();
  });

  it("does NOT spawn the graceful 'pebble kill' (no bundled-interpreter startup cost)", async () => {
    const pebble = vi.fn((args: string[]) => ({ cmd: "C:\\py\\PebbleStudioEmu.exe", args, env: {} }));
    const d = deps({ pebble, readFile: vi.fn(async () => ""), rm: vi.fn(async () => {}), portOpen: vi.fn(async () => false) });
    await makeWinBootDeps(d).reap();
    expect(pebble).not.toHaveBeenCalled();
  });
});

describe("makeWinBootDeps preflight — foreign port-collision guard", () => {
  it("resolves when both VNC and ws ports are free", async () => {
    const b = makeWinBootDeps(deps({ portOpen: vi.fn(async () => false) }));
    await expect(b.preflight!()).resolves.toBeUndefined();
  });

  it("throws a clear, actionable error when a port is still held after teardown", async () => {
    const b = makeWinBootDeps(deps({ portOpen: vi.fn(async () => true) }));
    await expect(b.preflight!()).rejects.toThrow(/already in use.*(WSL|Pebble Studio instance)/i);
  });

  it("names the specific port(s) in use", async () => {
    // Only the RFB port (5901) is held.
    const portOpen = vi.fn(async (_h: string, p: number) => p === 5901);
    const b = makeWinBootDeps(deps({ portOpen }));
    await expect(b.preflight!()).rejects.toThrow(/5901/);
  });
});

describe("makeWinBootDeps deadChild — boot-time child liveness", () => {
  const state = JSON.stringify({
    basalt: { "4.9.169": { qemu: { pid: 11 }, pypkjs: { pid: 12 }, websockify: { pid: 13 } } },
    emery: { "4.9.169": { qemu: { pid: 21 }, pypkjs: { pid: 22 }, websockify: { pid: 23 } } },
  });

  it("names a dead websockify or pypkjs from this platform's state entry", async () => {
    const dead = new Set<number>([13]);
    const pidAlive = vi.fn((pid: number) => !dead.has(pid));
    const b = makeWinBootDeps(deps({ readFile: vi.fn(async () => state), pidAlive }));
    expect(await b.deadChild!("basalt")).toBe("websockify");
    dead.clear(); dead.add(12);
    expect(await b.deadChild!("basalt")).toBe("pypkjs");
    dead.clear(); dead.add(22); dead.add(11);
    // Another platform's dead pypkjs and this platform's qemu are not its business.
    expect(await b.deadChild!("basalt")).toBeNull();
    expect(pidAlive).not.toHaveBeenCalledWith(11);
  });

  it("is null when the state file is missing or has no entry for the platform", async () => {
    const pidAlive = vi.fn(() => false);
    expect(await makeWinBootDeps(deps({ pidAlive })).deadChild!("basalt")).toBeNull();
    const b = makeWinBootDeps(deps({ readFile: vi.fn(async () => state), pidAlive }));
    expect(await b.deadChild!("chalk")).toBeNull();
  });

  it("isPidAlive: ESRCH is dead, EPERM and success are alive", () => {
    const err = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
    expect(isPidAlive(5, err("ESRCH"))).toBe(false);
    expect(isPidAlive(5, err("EPERM"))).toBe(true);
    expect(isPidAlive(5, () => true)).toBe(true);
    expect(isPidAlive(process.pid)).toBe(true);
  });
});

describe("windows killAll does not run pebble kill", () => {
  it("terminates live pids via the sweep and never spawns `pebble kill`", async () => {
    const pebble = vi.fn((args: string[]) => ({ cmd: "C:\\py\\PebbleStudioEmu.exe", args, env: {} }));
    const state = JSON.stringify({ emery: { "4.9": { qemu: { pid: 4242 }, pypkjs: { pid: 4243 }, websockify: { pid: 4244 } } } });
    const rm = vi.fn(async () => {});
    const d = deps({
      pebble,
      readFile: vi.fn(async () => state),
      pidsByImage: vi.fn(async (img: string) => (img === "qemu-pebble.exe" ? [4242] : img === "PebbleStudioEmu.exe" ? [4240] : [])),
      imageOfPid: vi.fn(async (_pid: number) => "PebbleStudioEmu.exe"),
      rm,
      portOpen: vi.fn(async () => false),
    });
    await makeWinBootDeps(d).killAll();
    // Supervisor first, then qemu, then the state-file bridge + proxy.
    expect(d.killPid.mock.calls.map(([p]) => p)).toEqual([4240, 4242, 4243, 4244]);
    expect(pebble).not.toHaveBeenCalledWith(["kill"]);
    expect(d.run.mock.calls.some(([, args]: [string, string[]]) => args?.includes("kill"))).toBe(false);
    // The state file is still removed after a clean kill.
    expect(rm).toHaveBeenCalled();
  });
});

describe("verifiedClean skips only when ports are free", () => {
  const clean = (over = {}) => deps({
    readFile: vi.fn(async () => ""),
    pidsByImage: vi.fn(async (img: string) => (img === "qemu-pebble.exe" ? [72480] : [])),
    rm: vi.fn(async () => {}),
    portOpen: vi.fn(async () => false),
    ...over,
  });

  it("after a clean killAll, a second killAll does no tasklist or kill calls when the ports are free", async () => {
    const d = clean();
    const b = makeWinBootDeps(d);
    await b.killAll();
    expect(d.killPid).toHaveBeenCalledWith(72480);
    d.pidsByImage.mockClear(); d.killPid.mockClear(); d.imageOfPid.mockClear(); d.run.mockClear();
    await b.killAll();
    expect(d.pidsByImage).not.toHaveBeenCalled();
    expect(d.imageOfPid).not.toHaveBeenCalled();
    expect(d.killPid).not.toHaveBeenCalled();
    expect(d.run).not.toHaveBeenCalled();
    expect(d.portOpen).toHaveBeenCalled(); // the skip is gated on the port probes
  });

  it("when a port probe says busy, it does the full teardown (and preflight still names the foreign port)", async () => {
    let busy = false;
    const d = clean({ portOpen: vi.fn(async (_h: string, p: number) => busy && p === 6080) });
    const b = makeWinBootDeps(d);
    await b.killAll();
    // A FOREIGN listener (none of our pids) now holds ws :6080.
    d.pidsByImage.mockClear(); d.pidsByImage.mockImplementation(async () => [] as number[]);
    busy = true;
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled(); // full sweep, not skipped
    await expect(b.preflight!()).rejects.toThrow(/6080 is already in use by another process/);
    // Still held after that teardown ⇒ not clean: the next killAll sweeps again.
    busy = false;
    d.pidsByImage.mockClear();
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled();
  });

  it("after bootControl, the flag is cleared", async () => {
    const d = clean();
    const b = makeWinBootDeps(d);
    await b.killAll();
    await b.bootControl("basalt");
    d.pidsByImage.mockClear(); d.killPid.mockClear();
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled();
    expect(d.killPid).toHaveBeenCalledWith(72480);
  });

  it("reap overlapping a spawn never marks clean", async () => {
    let releaseSweep!: () => void;
    const gate = new Promise<void>((r) => { releaseSweep = r; });
    let gated = true;
    const d = clean({
      pidsByImage: vi.fn(async (_img: string) => { if (gated) await gate; return [] as number[]; }),
    });
    const b = makeWinBootDeps(d);
    const reaping = b.reap(); // its tasklist snapshot is in flight…
    await new Promise((r) => setTimeout(r, 0));
    expect(d.pidsByImage).toHaveBeenCalled();
    await b.bootControl("basalt"); // …when a new stack is spawned (ports not bound yet)
    gated = false;
    releaseSweep();
    await reaping; // ports read free, but the snapshot predates the spawn
    d.pidsByImage.mockClear();
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled(); // full sweep, not skipped
  });

  it("tasklist timeout never marks clean", async () => {
    // A wedged/timed-out image enumeration (pidsByImage → null) is an unknown, not "none".
    const rm = vi.fn(async () => {});
    const d = clean({ rm, pidsByImage: vi.fn(async (img: string) => (img === "qemu-pebble.exe" ? null : [])) });
    const b = makeWinBootDeps(d);
    await b.killAll();
    expect(rm).toHaveBeenCalled(); // otherwise unchanged: the state file still goes
    d.pidsByImage.mockClear();
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled();
  });

  it("bootControl clears the flag even when detachSpawn throws", async () => {
    const d = clean({ detachSpawn: vi.fn(async () => { throw new Error("spawn failed"); }) });
    const b = makeWinBootDeps(d);
    await b.killAll();
    await expect(b.bootControl("basalt")).rejects.toThrow("spawn failed");
    d.pidsByImage.mockClear();
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled();
  });

  it("an indeterminate killAll (state pid unverifiable) does not set the flag", async () => {
    const state = JSON.stringify({ emery: { "4.9": { qemu: { pid: 7002 } } } });
    const d = clean({ readFile: vi.fn(async () => state), imageOfPid: vi.fn(async () => null) });
    const b = makeWinBootDeps(d);
    await b.killAll();
    d.pidsByImage.mockClear();
    await b.killAll();
    expect(d.pidsByImage).toHaveBeenCalled();
  });
});

describe("stop settles on its own kill instead of re-sweeping", () => {
  // EMU_IMAGES = supervisor + qemu → one sweep enumerates exactly two images.
  const ENUMS_PER_SWEEP = 2;
  const killing = (over = {}) => deps({
    readFile: vi.fn(async () => ""),
    pidsByImage: vi.fn(async (img: string) => (img === "qemu-pebble.exe" ? [72480] : img === "PebbleStudioEmu.exe" ? [14952] : [])),
    rm: vi.fn(async () => {}),
    ...over,
  });

  it("reap settles without a second sweep when ports free shortly after the kill", async () => {
    vi.useFakeTimers();
    try {
      // Two port probes per portsFree poll: the first 2 polls report held, then free.
      let probes = 0;
      const d = killing({ portOpen: vi.fn(async () => { probes++; return probes <= 4; }) });
      const b = makeWinBootDeps(d);
      const done = b.reap();
      await vi.advanceTimersByTimeAsync(1000);
      await done;
      expect(d.killPid).toHaveBeenCalledWith(72480);
      expect(d.killPid).toHaveBeenCalledWith(14952);
      expect(d.pidsByImage).toHaveBeenCalledTimes(ENUMS_PER_SWEEP); // exactly ONE sweep
      // Settled on our own kill ⇒ verifiedClean: the next killAll only probes ports.
      d.pidsByImage.mockClear(); d.killPid.mockClear();
      await b.killAll();
      expect(d.pidsByImage).not.toHaveBeenCalled();
      expect(d.killPid).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reap falls back to re-sweep when a port stays held past the grace window", async () => {
    vi.useFakeTimers();
    try {
      const d = killing({ portOpen: vi.fn(async () => true) });
      const b = makeWinBootDeps(d);
      let settled = false;
      const done = b.reap().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(900);
      // Inside the grace window: still polling, no re-sweep yet.
      expect(d.pidsByImage).toHaveBeenCalledTimes(ENUMS_PER_SWEEP);
      await vi.advanceTimersByTimeAsync(200);
      // Grace expired with the port held → the existing re-sweep loop runs.
      expect(d.pidsByImage.mock.calls.length).toBeGreaterThan(ENUMS_PER_SWEEP);
      // Still bounded by the settle budget (the grace sits inside it).
      await vi.advanceTimersByTimeAsync(5000);
      expect(settled).toBe(true);
      await done;
      d.pidsByImage.mockClear();
      d.portOpen.mockImplementation(async () => false);
      await b.killAll(); // never settled ⇒ not clean ⇒ full sweep even with ports free
      expect(d.pidsByImage).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reap with nothing killed keeps the foreign-owner bail-out", async () => {
    vi.useFakeTimers();
    try {
      const d = killing({ pidsByImage: vi.fn(async () => [] as number[]), portOpen: vi.fn(async () => true) });
      let settled = false;
      const done = makeWinBootDeps(d).reap().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0); // no grace-window wait at all
      expect(settled).toBe(true);
      await done;
      expect(d.killPid).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
