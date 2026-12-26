import { describe, it, expect, vi, afterEach } from "vitest";
import { applyMicPermission, reapplyMicPermissions, reapplyAndReport, normalizeUuid, createSerialQueue, PERMISSION_TIMEOUT_MS } from "../../src/main/micPermissions.js";

const U = "0123abcd-0123-4abc-8def-0123456789ab";
const ok = { code: 0, stdout: "", stderr: "" };

afterEach(() => { vi.useRealTimers(); });

describe("applyMicPermission", () => {
  it("targets the board so the driver adds --vnc", async () => {
    const run = vi.fn(async (_a: string[]) => ok);
    expect(await applyMicPermission(run, "emery", U, "grant")).toBeNull();
    expect(run).toHaveBeenCalledWith(["emu-permission", "WatchMicrophone", "--grant", "--uuid", U, "--emulator", "emery"], { timeoutMs: PERMISSION_TIMEOUT_MS });
  });
  it("reports non-zero exit and throws", async () => {
    expect(await applyMicPermission(async () => ({ code: 1, stdout: "", stderr: "boom" }), "emery", U, "deny")).toContain("boom");
    expect(await applyMicPermission(async () => { throw new Error("x"); }, "emery", U, "deny")).toBe("x");
  });
  it("passes timeoutMs to runPebble and returns an error on timeout; the queue continues", async () => {
    const queue = createSerialQueue();
    const seen: unknown[] = [];
    const timesOut = vi.fn(async (_a: string[], opts?: { timeoutMs?: number }) => { seen.push(opts); return { code: -1, stdout: "", stderr: "timed out after 20000ms" }; });
    const first = await queue.run(() => applyMicPermission(timesOut, "emery", U, "grant"));
    expect(seen).toEqual([{ timeoutMs: PERMISSION_TIMEOUT_MS }]);
    expect(first).toContain("timed out");
    const run = vi.fn(async (_a: string[]) => ok);
    expect(await queue.run(() => applyMicPermission(run, "emery", U, "deny"))).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("refuses off mic boards", async () => {
    const run = vi.fn(async () => ok);
    expect(await applyMicPermission(run, "basalt", U, "deny")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });
  it("reapply attempts all and returns first error", async () => {
    const run = vi.fn(async (a: string[]) => (a.includes("--grant") ? { code: 1, stdout: "", stderr: "bad" } : ok));
    const U2 = "0123abcd-0123-4abc-8def-0123456789ac";
    const prefs: Record<string, "grant" | "deny"> = { [U]: "grant", [U2]: "deny" };
    const deps = { runPebble: run, board: "gabbro", uuids: [U, U2], read: (u: string) => prefs[u], queue: createSerialQueue() };
    const e = await reapplyMicPermissions(deps);
    expect(run).toHaveBeenCalledTimes(2);
    expect(e).toContain("bad");
    expect(await reapplyMicPermissions({ ...deps, board: "basalt" })).toBeNull();
  });
  it("a setPermission during the re-apply loop wins (stale value never applied after it)", async () => {
    const applied: string[] = [];
    const gates: (() => void)[] = [];
    const run = vi.fn((a: string[]) => new Promise<typeof ok>((res) => { applied.push(a[2]); gates.push(() => res(ok)); }));
    const U2 = "0123abcd-0123-4abc-8def-0123456789ac";
    const prefs: Record<string, string> = { [U]: "grant", [U2]: "grant" };
    const queue = createSerialQueue();
    const loop = reapplyMicPermissions({ runPebble: run, board: "emery", uuids: [U, U2], read: (u) => prefs[u] as "grant", queue });
    await Promise.resolve();
    // user denies U2 while U's apply is in flight: apply + save inside one queued op
    const set = queue.run(async () => { await applyMicPermission(run, "emery", U2, "deny"); prefs[U2] = "deny"; });
    gates[0](); await vi.waitFor(() => expect(gates.length).toBe(2));
    // queued order: loop's U2 apply (read before the user's save), then the user's deny
    gates[1](); await vi.waitFor(() => expect(gates.length).toBe(3));
    gates[2](); await Promise.all([loop, set]);
    const forU2 = run.mock.calls.filter((c) => c[0].includes(U2)).map((c) => c[0][2]);
    expect(forU2[forU2.length - 1]).toBe("--deny");
  });
  it("a cancelled token mid-loop stops the remaining applies", async () => {
    let cancelled = false;
    const run = vi.fn(async () => { cancelled = true; return ok; });
    const U2 = "0123abcd-0123-4abc-8def-0123456789ac";
    await reapplyMicPermissions({ runPebble: run, board: "emery", uuids: [U, U2], read: () => "grant", cancelled: () => cancelled, queue: createSerialQueue() });
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("an entry now default is applied as --reset", async () => {
    const run = vi.fn(async (_a: string[]) => ok);
    await reapplyMicPermissions({ runPebble: run, board: "emery", uuids: [U], read: () => "default", queue: createSerialQueue() });
    expect(run.mock.calls[0][0]).toContain("--reset");
  });
});
describe("normalizeUuid", () => {
  it("lowercases valid, rejects the rest", () => {
    expect(normalizeUuid(U.toUpperCase())).toBe(U);
    for (const b of ["__proto__", "constructor", "", "x", `${U}0`, 5, null]) expect(normalizeUuid(b)).toBeNull();
  });
});

describe("reapplyAndReport", () => {
  const mk = (run: (a: string[]) => Promise<typeof ok>) => {
    const mic = { noteError: vi.fn(), clearNote: vi.fn() };
    const log = vi.fn();
    const deps = { runPebble: run, board: "emery", uuids: [U], read: () => "grant" as const, queue: createSerialQueue(), mic, log };
    return { mic, log, deps };
  };
  it("kickMicPermissions success calls clearNote", async () => {
    const { mic, deps } = mk(async () => ok);
    await reapplyAndReport(deps);
    expect(mic.clearNote).toHaveBeenCalledTimes(1);
    expect(mic.noteError).not.toHaveBeenCalled();
  });
  it("a failure notes the error and logs it", async () => {
    const { mic, log, deps } = mk(async () => ({ code: 1, stdout: "", stderr: "bad" }));
    await reapplyAndReport(deps);
    expect(mic.noteError).toHaveBeenCalledWith(expect.stringContaining("bad"));
    expect(mic.clearNote).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[mic] permission re-apply:"));
  });
  it("a cancelled token applies nothing and reports nothing", async () => {
    const run = vi.fn(async () => ok);
    const { mic, deps } = mk(run);
    await reapplyAndReport({ ...deps, token: { cancelled: true } });
    expect(run).not.toHaveBeenCalled();
    expect(mic.clearNote).not.toHaveBeenCalled();
  });
});
