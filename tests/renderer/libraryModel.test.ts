import { describe, it, expect } from "vitest";
import type { LibraryEntry, PbwInfo } from "../../src/shared/types.js";
import {
  FILTER_KEY,
  groupOf,
  groupEntries,
  libraryIndexForGroupMove,
  rowMeta,
  showsGear,
  displayName,
  isRoundOnly,
  loadFilter,
  firstLine,
} from "../../src/renderer/components/libraryModel.js";

const E = (path: string, kind?: "face" | "app", extra: Partial<PbwInfo> = {}): LibraryEntry =>
  kind
    ? { path, info: { uuid: path, name: path, version: "1.0", kind, platforms: ["emery"], configurable: false, ...extra } }
    : { path, error: "Can't read this file" };

describe("libraryModel", () => {
  it("groups in library order; unreadable files group under Apps", () => {
    const g = groupEntries([E("f1", "face"), E("a1", "app"), E("x"), E("f2", "face")], "all");
    expect(g.faces.map((e) => e.path)).toEqual(["f1", "f2"]);
    expect(g.apps.map((e) => e.path)).toEqual(["a1", "x"]);
    expect(groupEntries([E("f1", "face"), E("a1", "app")], "face").apps).toEqual([]);
    expect(groupEntries([E("f1", "face"), E("a1", "app")], "app").faces).toEqual([]);
    expect(groupOf(E("x"))).toBe("app");
  });

  // Review Focus 4 (pure mapping): a move inside a group maps to the full library index.
  it("maps a move inside a group to the full library index (interleaved apps stay put)", () => {
    const paths = ["f1", "a1", "f2", "a2", "f3"]; const faces = ["f1", "f2", "f3"];
    expect(libraryIndexForGroupMove(paths, faces, "f3", 0)).toBe(0);   // → f3 f1 a1 f2 a2
    expect(libraryIndexForGroupMove(paths, faces, "f1", 2)).toBe(4);   // → a1 f2 a2 f3 f1
    expect(libraryIndexForGroupMove(paths, faces, "f1", 1)).toBe(2);   // → a1 f2 f1 a2 f3
    // Apply LibraryStore.move's remove-then-insert semantics and check the whole order.
    const apply = (from: string, k: number): string[] => {
      const to = libraryIndexForGroupMove(paths, faces, from, k);
      const next = paths.filter((p) => p !== from);
      next.splice(to, 0, from);
      return next;
    };
    // No-op drops leave everything (including interleaved apps) where it is.
    expect(apply("f1", 0)).toEqual(["f1", "a1", "f2", "a2", "f3"]);
    expect(apply("f3", 2)).toEqual(["f1", "a1", "f2", "a2", "f3"]);
    expect(apply("f2", 1)).toEqual(["f1", "a1", "f2", "a2", "f3"]);
    // Up across an interleaved app: anchors before the peer it lands on.
    expect(apply("f3", 1)).toEqual(["f1", "a1", "f3", "f2", "a2"]);
    // Down across an interleaved app: anchors after the peer it passes.
    expect(apply("f2", 2)).toEqual(["f1", "a1", "a2", "f3", "f2"]);
  });

  it("meta: Running, then version, then a platform warning", () => {
    const e = E("f1", "face", { platforms: ["basalt"] });
    expect(rowMeta(e, { live: true, runningPath: "f1", loaded: new Set(["f1"]), platform: "emery" }))
      .toEqual([{ text: "Running" }, { text: "1.0" }, { text: "Not built for Pebble Time 2", tone: "warn" }]);
    expect(rowMeta(e, { live: true, runningPath: "x", loaded: new Set(["f1"]), platform: "basalt" })).toEqual([{ text: "On watch" }, { text: "1.0" }]);
    expect(rowMeta(e, { live: false, runningPath: "f1", loaded: new Set(["f1"]), platform: "basalt" })).toEqual([{ text: "1.0" }]);
  });

  it("meta for an unreadable file is the quiet error note", () => {
    expect(rowMeta(E("x"), { live: true, runningPath: null, loaded: new Set(["x"]), platform: "emery" }))
      .toEqual([{ text: "On watch" }, { text: "Can't read this file" }]);
  });

  it("gear shows when live for configurable or unreadable entries", () => {
    expect(showsGear(E("a", "app", { configurable: true }), true)).toBe(true);
    expect(showsGear(E("a", "app"), true)).toBe(false);
    expect(showsGear(E("x"), true)).toBe(true);
    expect(showsGear(E("x"), false)).toBe(false);
  });

  it("names entries by info.name, else by file name", () => {
    expect(displayName(E("C:\\x\\a.pbw", "app", { name: "Alpha" }))).toBe("Alpha");
    expect(displayName(E("C:\\x\\c.pbw"))).toBe("c.pbw");
  });

  it("is round only when every platform is round", () => {
    expect(isRoundOnly(E("r", "face", { platforms: ["chalk", "gabbro"] }))).toBe(true);
    expect(isRoundOnly(E("r", "face", { platforms: ["chalk", "basalt"] }))).toBe(false);
    expect(isRoundOnly(E("r", "face", { platforms: [] }))).toBe(false);
    expect(isRoundOnly(E("x"))).toBe(false);
  });

  it("loads a saved filter, falling back to all", () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null } as Storage;
    expect(loadFilter(s)).toBe("all");
    m.set(FILTER_KEY, "face");
    expect(loadFilter(s)).toBe("face");
    m.set(FILTER_KEY, "bogus");
    expect(loadFilter(s)).toBe("all");
  });
});

describe("firstLine", () => {
  it("keeps only the trimmed first line of an Error or a value", () => {
    expect(firstLine(new Error("  boom \nstack"))).toBe("boom");
    expect(firstLine("plain")).toBe("plain");
    expect(firstLine(new Error(""))).toBe("");
  });
});
