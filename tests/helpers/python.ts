import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** The bundled interpreter Studio ships (vendor/, gitignored: absent on a fresh clone). */
export const VENDOR_PY = resolve(__dirname, "../../vendor/pebble-py/PebbleStudioEmu.exe");
/** The bundled interpreter's site-packages (pypkjs, libpebble2, websocket-client, ...). */
export const VENDOR_SITE = resolve(__dirname, "../../vendor/pebble-py/Lib/site-packages");

let cached: string | null | undefined;

/** Absolute path of the interpreter `cmd args` runs, or null when it doesn't start. */
function probe(cmd: string, args: string[]): string | null {
  const v = spawnSync(cmd, [...args, "--version"], { encoding: "utf8", windowsHide: true, timeout: 15_000 });
  if (v.error || v.status !== 0) return null;
  const exe = spawnSync(cmd, [...args, "-I", "-c", "import sys; print(sys.executable)"], { encoding: "utf8", windowsHide: true, timeout: 15_000 });
  const path = exe.status === 0 ? exe.stdout.trim() : "";
  return path && existsSync(path) ? path : null;
}

/**
 * A Python 3 for the bundled-python tests: the vendor exe, else `py -3` (Windows), else `python`
 * (each must answer `--version`). Returns an executable path tests can spawn with `-I`,
 * or null when none exists. Cached for the test file.
 */
export function findPython(): string | null {
  if (cached !== undefined) return cached;
  // PEBBLE_TEST_NO_VENDOR_PY=1 skips the vendor exe, to check the suite on the fallback Python.
  if (process.platform === "win32" && existsSync(VENDOR_PY) && process.env.PEBBLE_TEST_NO_VENDOR_PY !== "1") {
    const v = spawnSync(VENDOR_PY, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 15_000 });
    if (!v.error && v.status === 0) return (cached = VENDOR_PY);
  }
  cached = (process.platform === "win32" ? probe("py", ["-3"]) : null) ?? probe("python", []);
  return cached;
}

/** True when `py -I` can import every module (a fallback Python lacks the vendor packages). */
export function pythonHas(py: string | null, ...modules: string[]): boolean {
  if (!py) return false;
  const r = spawnSync(py, ["-I", "-c", modules.map((m) => `import ${m}`).join("; ")], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  return r.status === 0;
}

/** Returns `skip`, printing why when it is true, for `describe.skipIf` / `it.skipIf`. */
export function skipNote(skip: boolean, reason: string): boolean {
  if (skip) console.warn(`[skip] ${reason}`);
  return skip;
}
