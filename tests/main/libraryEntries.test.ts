import { describe, it, expect, vi } from "vitest";
import { listEntries } from "../../src/main/libraryEntries.js";
import type { PbwInfoCache } from "../../src/main/pbwInfo.js";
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
