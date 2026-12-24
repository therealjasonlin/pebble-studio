import { describe, it, expect } from "vitest";
import { loadFinish, saveFinish, migrateBezel } from "../../src/renderer/chrome/finishStore.js";

const mem = (): Storage => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: () => null, get length() { return m.size; } } as Storage; };

describe("finishStore", () => {
  it("defaults to the model's first finish", () => { expect(loadFinish("emery", mem())).toBe("black"); });
  it("round-trips a saved finish", () => { const s = mem(); saveFinish("chalk", "silver20", s); expect(loadFinish("chalk", s)).toBe("silver20"); expect(s.getItem("pebble-studio:finish:chalk")).toBe("silver20"); });
  it("an unknown saved key falls back to the first finish", () => { const s = mem(); s.setItem("pebble-studio:finish:basalt", "gold"); expect(loadFinish("basalt", s)).toBe("grey"); });
  it("migrates the old bezel key to round finishes once, never overwriting", () => {
    const s = mem(); s.setItem("pebble-studio:screen-bezel", "white"); saveFinish("gabbro", "rose", s);
    migrateBezel(s);
    expect(loadFinish("chalk", s)).toBe("silver");
    expect(loadFinish("gabbro", s)).toBe("rose");
    expect(loadFinish("emery", s)).toBe("black");
    expect(s.getItem("pebble-studio:screen-bezel")).toBeNull();
  });
  it("maps black to black20 on chalk and black on gabbro", () => {
    const s = mem(); s.setItem("pebble-studio:screen-bezel", "black");
    migrateBezel(s);
    expect(s.getItem("pebble-studio:finish:chalk")).toBe("black20");
    expect(s.getItem("pebble-studio:finish:gabbro")).toBe("black");
  });
  it("ignores a garbage bezel value but still removes the old key", () => {
    const s = mem(); s.setItem("pebble-studio:screen-bezel", "purple"); migrateBezel(s);
    expect(loadFinish("chalk", s)).toBe("rose");
    expect(s.getItem("pebble-studio:screen-bezel")).toBeNull();
  });
  it("does nothing when the old key is absent", () => { const s = mem(); migrateBezel(s); migrateBezel(s); expect(s.length).toBe(0); });
});
