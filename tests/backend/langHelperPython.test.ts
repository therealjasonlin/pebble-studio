import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LANG_HELPER_PY } from "../../src/main/backend/winHelpers.js";
import { findPython, pythonHas, skipNote } from "../helpers/python.js";

const PY = findPython() ?? "";
const noPy = skipNote(!PY, "no Python found (vendor exe, py -3, python): lang helper probes skipped");
const noPebble = noPy || skipNote(!pythonHas(PY, "libpebble2"), `${PY} has no libpebble2 (vendor pebble-py not staged): english packet test skipped`);

describe.skipIf(noPebble)("bundled python: lang helper english packet", () => {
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

describe.skipIf(noPy)("bundled python: lang helper BlobResponse token matching", () => {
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
  // A stub libpebble2.protocol.blobdb (first on sys.path) and a fake pebble whose queue answers
  // the token _set_english actually sent, after a stale reply with another token.
  const runEnglish = (answers: string): { out: string; status: number | null } => {
    const dir = mkdtempSync(join(tmpdir(), "lh-"));
    const helper = join(dir, "pb-lang-helper.py");
    writeFileSync(helper, LANG_HELPER_PY, "utf8");
    const stubs = join(dir, "stubs");
    mkdirSync(join(stubs, "libpebble2", "protocol"), { recursive: true });
    writeFileSync(join(stubs, "libpebble2", "__init__.py"), "", "utf8");
    writeFileSync(join(stubs, "libpebble2", "protocol", "__init__.py"), "", "utf8");
    writeFileSync(join(stubs, "libpebble2", "protocol", "blobdb.py"), [
      "class BlobResponse(object): pass",
      "class BlobStatus: Success = 1; GeneralFailure = 2",
      "class BlobCommand(object):",
      "    def __init__(self, **kw): self.__dict__.update(kw)",
      "class InsertCommand(BlobCommand): pass",
    ].join("\n"), "utf8");
    const probe = join(dir, "probe.py");
    writeFileSync(probe, [
      "import sys, importlib.util",
      "sys.path.insert(0, sys.argv[2])",
      "from libpebble2.protocol import blobdb",
      "spec = importlib.util.spec_from_file_location('pb_lang_helper', sys.argv[1])",
      "m = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(m)",
      "class R:",
      "    def __init__(self, token, response): self.token = token; self.response = response",
      "class Q:",
      "    def __init__(self, pebble, answers): self.pebble = pebble; self.answers = answers; self.closed = False",
      "    def get(self, timeout=None):",
      "        if not self.answers: raise TimeoutError('queue empty')",
      "        tok = self.pebble.sent[0].token",
      "        delta, status = self.answers.pop(0)",
      "        return R(tok + delta, status)",
      "    def close(self): self.closed = True",
      "class P:",
      "    def __init__(self, answers): self.sent = []; self.q = Q(self, answers)",
      "    def get_endpoint_queue(self, ep):",
      "        assert ep is blobdb.BlobResponse, ep",
      "        return self.q",
      "    def send_packet(self, pk): self.sent.append(pk)",
      "S, F = blobdb.BlobStatus.Success, blobdb.BlobStatus.GeneralFailure",
      "p = P(" + answers + ")",
      "try:",
      "    m._set_english(p, 1.0)",
      "    print('RESULT ok')",
      "except Exception as e:",
      "    print('RESULT %s %s' % (type(e).__name__, e))",
      "assert p.q.closed, 'queue left open'",
      "pk = p.sent[0]",
      "assert len(p.sent) == 1 and pk.database == 0x0C, p.sent",
      "assert pk.content.key == b'langEnglish' and pk.content.value == bytes([1]), pk.content.__dict__",
      "print('OK')",
    ].join("\n"), "utf8");
    const r = spawnSync(PY, ["-I", probe, helper, stubs], { encoding: "utf8", windowsHide: true });
    return { out: r.stdout + r.stderr, status: r.status };
  };
  it("_set_english skips a stale reply and accepts the matching Success", () => {
    const r = runEnglish("[(1, F), (0, S)]");
    expect(r.out).toContain("RESULT ok");
    expect(r.out).toContain("OK");
    expect(r.status).toBe(0);
  });
  it("_set_english raises when the matching reply is a failure", () => {
    const r = runEnglish("[(1, S), (0, F)]");
    expect(r.out).toContain("RESULT RuntimeError watch refused the English reset (2)");
    expect(r.out).toContain("OK");
  });
  it("_set_english times out when only stale replies arrive", () => {
    const r = runEnglish("[(1, S)]");
    expect(r.out).toContain("RESULT TimeoutError");
    expect(r.out).toContain("OK");
  });
});
