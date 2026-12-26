import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { VENDOR_PY, findPython, pythonHas, skipNote } from "./python.js";

describe("tests/helpers/python findPython", () => {
  it("returns an interpreter that answers --version, the vendor exe first, or null", () => {
    const py = findPython();
    if (py === null) return; // no Python on this host: callers skip
    const v = spawnSync(py, ["--version"], { encoding: "utf8", windowsHide: true });
    expect(v.status).toBe(0);
    expect(`${v.stdout}${v.stderr}`).toMatch(/^Python 3\./);
    if (process.platform === "win32" && existsSync(VENDOR_PY) && process.env.PEBBLE_TEST_NO_VENDOR_PY !== "1") expect(py).toBe(VENDOR_PY);
    expect(findPython()).toBe(py); // cached
  });
  it("pythonHas reports importable modules, and is false without a Python", () => {
    expect(pythonHas(null, "json")).toBe(false);
    const py = findPython();
    if (py === null) return;
    expect(pythonHas(py, "json", "os")).toBe(true);
    expect(pythonHas(py, "no_such_module_pebble_studio")).toBe(false);
  });
  it("skipNote passes the condition through", () => {
    expect(skipNote(false, "unused")).toBe(false);
    expect(skipNote(true, "skipNote self-test (expected)")).toBe(true);
  });
});
