import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ThumbStore } from "../../src/main/thumbs.js";

const UUID = "0A1B2C3D-0000-4000-8000-1234567890AB";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe("ThumbStore", () => {
  let dir: string;
  let t: ThumbStore;
  beforeEach(() => {
    dir = path.join(mkdtempSync(path.join(tmpdir(), "thumb-")), "thumbs");
    t = new ThumbStore(dir);
  });

  it("rejects a non-uuid, an oversized file and non-PNG bytes", async () => {
    await expect(t.save("../../evil", PNG)).rejects.toThrow();
    await expect(t.save(UUID, new Uint8Array(512 * 1024 + 1).fill(0x89))).rejects.toThrow();
    await expect(t.save(UUID, new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it("rejects traversal and separator ids", async () => {
    for (const id of ["..", "../x", "a/b", "a\\b", `${UUID}/../x`, `${UUID}.png`, `${UUID}\n`, ""]) {
      await expect(t.save(id, PNG)).rejects.toThrow();
      expect(await t.dataUrl(id)).toBeUndefined();
    }
  });

  it("rejects non-byte input", async () => {
    await expect(t.save(UUID, "nope" as unknown as Uint8Array)).rejects.toThrow();
  });

  it("round-trips as a data URL", async () => {
    await t.save(UUID, PNG);
    expect(await t.dataUrl(UUID)).toMatch(/^data:image\/png;base64,/);
  });

  it("writes only <lowercase uuid>.png, atomically", async () => {
    await t.save(UUID, PNG);
    expect(readdirSync(dir)).toEqual([`${UUID.toLowerCase()}.png`]);
    expect(await t.dataUrl(UUID.toLowerCase())).toBeDefined();
  });

  it("dataUrl is undefined when nothing saved", async () => {
    expect(await t.dataUrl(UUID)).toBeUndefined();
  });
});
