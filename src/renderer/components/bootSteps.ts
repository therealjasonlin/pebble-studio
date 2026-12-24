// Boot stepper model: maps the main process's emu:boot-progress notes
// (bootEmulator.ts) onto four user-facing steps.

/** 0 Start emulator, 1 Boot PebbleOS, 2 Connect phone bridge, 3 Install apps. */
export type BootStep = 0 | 1 | 2 | 3;

/** First matching rule wins; each rule's prefix is a real bootEmulator note. */
const RULES: [prefix: string, step: BootStep][] = [
  ["Ready", 3],
  ["Waiting for websockify", 2],
  ["Waiting for qemu VNC", 1],
  ["Waiting for emulator state file", 1],
  ["Killing stale emulator", 0],
  ["Checking emulator ports", 0],
  ["Stale stack cleared", 0],
  ["Preparing keymap", 0],
];

/** The step a progress note belongs to; never earlier than `current`, unknown notes keep it. */
export function bootStepFor(msg: string, current: BootStep): BootStep {
  for (const [prefix, step] of RULES) {
    if (msg.startsWith(prefix)) return step > current ? step : current;
  }
  return current;
}

export function BOOT_STEP_LABELS(appCount: number): [string, string, string, string] {
  const install = appCount <= 0 ? "Install apps" : `Install ${appCount} ${appCount === 1 ? "app" : "apps"}`;
  return ["Start emulator", "Boot PebbleOS", "Connect phone bridge", install];
}

/** Elapsed time for a finished step, e.g. "2.4 s". */
export function formatStepTime(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}
