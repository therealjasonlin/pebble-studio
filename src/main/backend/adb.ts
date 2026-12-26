import { win32 } from "node:path";
import { spawnRunner } from "./spawnRunner.js";
import type { RunResult } from "./BackendDriver.js";
import type { AdbDevice } from "../../shared/phone.js";

export type { AdbDevice };
export type AdbRun = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export const PHONE_APP_PACKAGE = "coredevices.coreapp";
const ADB_TIMEOUT_MS = 10000;

/** Possible adb.exe locations, best first. The caller picks the first that exists. */
export function adbCandidates(env: { PATH?: string; LOCALAPPDATA?: string }, chosen: string | null): string[] {
  const out: string[] = [];
  if (chosen) out.push(chosen);
  for (const dir of (env.PATH ?? "").split(";")) {
    const d = dir.trim();
    if (d) out.push(win32.join(d, "adb.exe"));
  }
  if (env.LOCALAPPDATA) out.push(win32.join(env.LOCALAPPDATA, "Android", "Sdk", "platform-tools", "adb.exe"));
  return out;
}

/** Parse `adb devices` (optionally `-l`) output. */
export function parseDevices(stdout: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const dev: AdbDevice = { serial: parts[0], state: parts[1] };
    const m = /\bmodel:(\S+)/.exec(line);
    if (m) dev.model = m[1];
    devices.push(dev);
  }
  return devices;
}

export function reverseArgs(serial: string, port: number): string[] {
  return ["-s", serial, "reverse", `tcp:${port}`, `tcp:${port}`];
}

export function reverseRemoveArgs(serial: string, port: number): string[] {
  return ["-s", serial, "reverse", "--remove", `tcp:${port}`];
}

export function broadcastArgs(serial: string, port: number): string[] {
  return [
    "-s", serial, "shell", "am", "broadcast",
    "-a", `${PHONE_APP_PACKAGE}.ADD_QEMU_WATCH`,
    "-n", `${PHONE_APP_PACKAGE}/${PHONE_APP_PACKAGE}.debug.QemuSetupReceiver`,
    "--es", "host", "127.0.0.1",
    "--ei", "port", String(port),
    "--ez", "connect", "true",
  ];
}

/** Bind an adb executable; every call is an argument array (no shell) with a 10 s timeout. */
export function makeAdb(
  exe: string,
  run: (cmd: string, args: string[], env?: Record<string, string>, timeoutMs?: number) => Promise<RunResult> = spawnRunner,
): AdbRun {
  return async (args) => {
    const r = await run(exe, args, undefined, ADB_TIMEOUT_MS);
    return { code: r.code, stdout: r.stdout, stderr: r.stderr };
  };
}
