import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PhonePrefs } from "../../src/main/phonePrefs.js";

describe("phonePrefs", () => {
  it('round-trips and defaults to "default"/false', () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "phone-prefs.json");
    const a = new PhonePrefs(f);
    expect(a.micPermission("u")).toBe("default");
    expect(a.pcMusic()).toBe(false);
    a.setMicPermission("u", "deny");
    a.setPcMusic(true);
    const b = new PhonePrefs(f);
    expect(b.micPermission("u")).toBe("deny");
    expect(b.pcMusic()).toBe(true);
    a.setMicPermission("u", "default");
    expect(new PhonePrefs(f).micPermission("u")).toBe("default");
  });
  it("corrupt file starts empty", () => {
    const f = path.join(mkdtempSync(path.join(tmpdir(), "pp-")), "p.json");
    writeFileSync(f, "{nope");
    expect(new PhonePrefs(f).micPermission("x")).toBe("default");
  });
});
