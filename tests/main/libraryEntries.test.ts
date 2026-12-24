import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { listEntries } from "../../src/main/libraryEntries.js";
import { PbwInfoCache, PbwReadError, PBW_READ_CONCURRENCY } from "../../src/main/pbwInfo.js";
import type { ThumbStore } from "../../src/main/thumbs.js";
import type { PbwInfo } from "../../src/shared/types.js";

const UUID = "0a1b2c3d-0000-4000-8000-1234567890ab";
const info: PbwInfo = { uuid: UUID, name: "N", version: "1.0", kind: "face", platforms: [], configurable: false };
const thumbs = (url?: string) => ({ dataUrl: vi.fn().mockResolvedValue(url) }) as unknown as ThumbStore;

describe("listEntries", () => {
  it("an unreadable file still lists by path with a quiet error", async () => {
    const cache = { get: vi.fn().mockRejectedValue(new Error("bad")) } as unknown as PbwInfoCache;
    expect(await listEntries(["C:\\x\\a.pbw"], cache, thumbs())).toEqual([{ path: "C:\\x\\a.pbw", error: "Can't read this file" }]);
  });

  it("one bad file does not affect the others, order kept", async () => {
    const get = vi.fn().mockImplementation(async (p: string) => {
      if (p === "b") throw new Error("bad");
      return info;
    });
    const out = await listEntries(["a", "b", "c"], { get } as unknown as PbwInfoCache, thumbs());
    expect(out.map((e) => e.path)).toEqual(["a", "b", "c"]);
    expect(out[0].info).toEqual(info);
    expect(out[1].error).toBe("Can't read this file");
    expect(out[2].info).toEqual(info);
  });

  it("attaches a saved thumbnail by uuid", async () => {
    const cache = { get: vi.fn().mockResolvedValue(info) } as unknown as PbwInfoCache;
    const th = thumbs("data:image/png;base64,AAAA");
    const out = await listEntries(["a"], cache, th, "basalt");
    expect(out[0].thumb).toBe("data:image/png;base64,AAAA");
    expect(th.dataUrl).toHaveBeenCalledWith(UUID);
    expect(cache.get).toHaveBeenCalledWith("a", "basalt");
  });

  it("omits thumb when none saved", async () => {
    const cache = { get: vi.fn().mockResolvedValue(info) } as unknown as PbwInfoCache;
    const out = await listEntries(["a"], cache, thumbs());
    expect("thumb" in out[0]).toBe(false);
  });
});

describe("listEntries with the real PbwInfoCache", () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "libentries-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const file = (name: string, body = "x"): string => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, body);
    return f;
  };

  it("a second list with an unchanged bad file does not read it again", async () => {
    const bad = file("bad.pbw");
    const read = vi.fn().mockRejectedValue(new PbwReadError("not a zip file"));
    const cache = new PbwInfoCache(read);
    const first = await listEntries([bad], cache, thumbs(), "basalt");
    expect(first[0].error).toBe("Can't read this file");
    const second = await listEntries([bad], cache, thumbs(), "emery");
    expect(second[0].error).toBe("Can't read this file");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("re-reads a bad file once it changes on disk", async () => {
    const bad = file("bad.pbw");
    const read = vi.fn().mockRejectedValueOnce(new PbwReadError("not a zip file")).mockResolvedValue(info);
    const cache = new PbwInfoCache(read);
    await listEntries([bad], cache, thumbs());
    fs.writeFileSync(bad, "fixed and longer");
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(bad, t, t);
    const out = await listEntries([bad], cache, thumbs());
    expect(out[0].info).toEqual(info);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads at most 4 uncached files at a time", async () => {
    expect(PBW_READ_CONCURRENCY).toBe(4);
    const paths = Array.from({ length: 10 }, (_, i) => file(`a${i}.pbw`));
    let active = 0;
    let peak = 0;
    const read = vi.fn().mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return info;
    });
    const out = await listEntries(paths, new PbwInfoCache(read), thumbs());
    expect(out.every((e) => e.info)).toBe(true);
    expect(read).toHaveBeenCalledTimes(10);
    expect(peak).toBe(4);
  });
});
