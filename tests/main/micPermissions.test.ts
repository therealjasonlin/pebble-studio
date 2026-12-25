import { describe, it, expect, vi, afterEach } from "vitest";
import { applyMicPermission, reapplyMicPermissions, normalizeUuid, createSerialQueue } from "../../src/main/micPermissions.js";

const U = "0123abcd-0123-4abc-8def-0123456789ab";
const ok = { code: 0, stdout: "", stderr: "" };

afterEach(() => { vi.useRealTimers(); });

describe("applyMicPermission", () => {
  it("targets the board so the driver adds --vnc", async () => {
    const run = vi.fn(async (_a: string[]) => ok);
    expect(await applyMicPermission(run, "emery", U, "grant")).toBeNull();
    expect(run).toHaveBeenCalledWith(["emu-permission", "WatchMicrophone", "--grant", "--uuid", U, "--emulator", "emery"]);
  });
  it("reports non-zero exit and throws", async () => {
    expect(await applyMicPermission(async () => ({ code: 1, stdout: "", stderr: "boom" }), "emery", U, "deny")).toContain("boom");
    expect(await applyMicPermission(async () => { throw new Error("x"); }, "emery", U, "deny")).toBe("x");
  });
  it("a hung runPebble yields a timeout error and the next queued op still runs", async () => {
    vi.useFakeTimers();
    const queue = createSerialQueue();
    const hung = vi.fn(() => new Promise<typeof ok>(() => {}));
    const first = queue.run(() => applyMicPermission(hung, "emery", U, "grant"));
    const run = vi.fn(async (_a: string[]) => ok);
    const second = queue.run(() => applyMicPermission(run, "emery", U, "deny"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await first).toBe("emu-permission timed out after 20 s.");
    expect(await second).toBeNull();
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
