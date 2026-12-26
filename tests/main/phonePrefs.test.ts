import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PhonePrefs } from "../../src/main/phonePrefs.js";

describe("phonePrefs", () => {
  it('round-trips and defaults to "default"/false', () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "phone-prefs.json");
    const a = new PhonePrefs(f);
    expect(a.micPermission("0123abcd-0123-4abc-8def-0123456789ab")).toBe("default");
    expect(a.pcMusic()).toBe(false);
    a.setMicPermission("0123abcd-0123-4abc-8def-0123456789ab", "deny");
    a.setPcMusic(true);
    const b = new PhonePrefs(f);
    expect(b.micPermission("0123abcd-0123-4abc-8def-0123456789ab")).toBe("deny");
    expect(b.pcMusic()).toBe(true);
    a.setMicPermission("0123abcd-0123-4abc-8def-0123456789ab", "default");
    expect(new PhonePrefs(f).micPermission("0123abcd-0123-4abc-8def-0123456789ab")).toBe("default");
  });
  it("corrupt file starts empty", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "p.json");
    writeFileSync(f, "{nope");
    expect(new PhonePrefs(f).micPermission("x")).toBe("default");
  });
});

describe("phonePrefs uuid keys", () => {
  const U = "0123abcd-0123-4abc-8def-0123456789ab";
  it("drops invalid keys on load and lowercases valid ones", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "p.json");
    writeFileSync(f, JSON.stringify({ micPermissions: { [U.toUpperCase()]: "grant", bad: "deny" } }).replace('"bad"', '"__proto__"'));
    const p = new PhonePrefs(f);
    expect(p.micPermission(U)).toBe("grant");
    expect(p.nonDefault()).toEqual([[U, "grant"]]);
  });
  it("proto-ish lookups return default and are not stored", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "p.json");
    const p = new PhonePrefs(f);
    expect(p.micPermission("__proto__")).toBe("default");
    expect(p.micPermission("constructor")).toBe("default");
    expect(() => p.setMicPermission("__proto__", "deny")).toThrow();
    expect(p.nonDefault()).toEqual([]);
  });
});

describe("phonePrefs adbPath", () => {
  it("defaults to null, round-trips, and clears", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "p.json");
    const a = new PhonePrefs(f);
    expect(a.adbPath()).toBeNull();
    a.setAdbPath("C:\\pt\\adb.exe");
    a.setPcMusic(true);
    const b = new PhonePrefs(f);
    expect(b.adbPath()).toBe("C:\\pt\\adb.exe");
    expect(b.pcMusic()).toBe(true);
    b.setAdbPath(null);
    expect(new PhonePrefs(f).adbPath()).toBeNull();
  });
  it("ignores a non-string adbPath on load", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "p.json");
    writeFileSync(f, JSON.stringify({ adbPath: 7 }));
    expect(new PhonePrefs(f).adbPath()).toBeNull();
  });
});
