import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LANG_HELPER_PY } from "../../src/main/backend/winHelpers.js";

const PY = resolve(__dirname, "../../vendor/pebble-py/PebbleStudioEmu.exe");
const hasPy = process.platform === "win32" && existsSync(PY);

describe.skipIf(!hasPy)("bundled python: lang helper english packet", () => {
  it("serialises to a BlobDB insert into Settings (0x0C) for key langEnglish = 1", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-"));
    const helper = join(dir, "pb-lang-helper.py");
    writeFileSync(helper, LANG_HELPER_PY, "utf8");
    const probe = join(dir, "probe.py");
    writeFileSync(probe, [
      "import sys, importlib.util",
      "spec = importlib.util.spec_from_file_location('pb_lang_helper', sys.argv[1])",
      "m = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(m)",
      "print(m._english_packet(0x1234).serialise().hex())",
    ].join("\n"), "utf8");
    const r = spawnSync(PY, ["-I", probe, helper], { encoding: "utf8", windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    const hex = r.stdout.trim();
    const key = Buffer.from("langEnglish").toString("hex");
    // command 0x01 | token 0x1234 LE | database 0x0C | key_size 11 | key | value_size 1 (LE16) | 0x01
    expect(hex).toBe(`01` + `3412` + `0c` + `0b` + key + `0100` + `01`);
  });
});

describe.skipIf(!hasPy)("bundled python: lang helper BlobResponse token matching", () => {
  it("skips a response with another token and returns the matching one", () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-"));
    const helper = join(dir, "pb-lang-helper.py");
    writeFileSync(helper, LANG_HELPER_PY, "utf8");
    const probe = join(dir, "probe.py");
    writeFileSync(probe, [
      "import sys, importlib.util",
      "spec = importlib.util.spec_from_file_location('pb_lang_helper', sys.argv[1])",
      "m = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(m)",
      "class R:",
      "    def __init__(self, token, tag): self.token = token; self.tag = tag",
      "items = [R(1, 'stale'), R(7, 'mine'), R(7, 'later')]",
      "assert m.wait_blob_response(iter(items), 7).tag == 'mine'",
      "assert m.wait_blob_response(iter([R(1, 'a')]), 7) is None",
      "print('OK')",
    ].join("\n"), "utf8");
    const r = spawnSync(PY, ["-I", probe, helper], { encoding: "utf8", windowsHide: true });
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("OK");
  });
  it("_set_english reads responses through the token matcher", () => {
    expect(LANG_HELPER_PY).toContain("wait_blob_response(");
  });
});
