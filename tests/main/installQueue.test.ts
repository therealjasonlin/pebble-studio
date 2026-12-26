import { describe, it, expect } from "vitest";
import { makeInstallQueue } from "../../src/main/installQueue.js";

describe("install queue", () => {
  it("never overlaps queued installs and survives a failure", async () => {
    const q = makeInstallQueue();
    const log: string[] = [];
    const job = (n: string, fail = false) => () =>
      (async () => {
        log.push(`start ${n}`);
        await new Promise((r) => setTimeout(r, 5));
        log.push(`end ${n}`);
        if (fail) throw new Error(n);
      })();
    const res = await Promise.allSettled([q(job("a")), q(job("b", true)), q(job("c"))]);
    expect(log).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
    expect(res.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });

  it("busy() is true only while a task body runs", async () => {
    const q = makeInstallQueue();
    expect(q.busy()).toBe(false);
    let release!: () => void;
    const seen: boolean[] = [];
    const a = q(() => new Promise<void>((r) => { seen.push(q.busy()); release = r; }));
    await Promise.resolve(); await Promise.resolve();
    expect(q.busy()).toBe(true);
    release();
    await a;
    expect(q.busy()).toBe(false);
    await expect(q(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(q.busy()).toBe(false);
    expect(seen).toEqual([true]);
  });
});
