import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import type { MicPermission } from "../shared/phone.js";

interface Shape { micPermissions: Record<string, MicPermission>; pcMusic: boolean }

/** `<userData>/phone-prefs.json`: per-app mic permission + the PC-music toggle. Atomic writes. */
export class PhonePrefs {
  private data: Shape = { micPermissions: {}, pcMusic: false };

  constructor(private readonly file: string) {
    try {
      const j = JSON.parse(readFileSync(file, "utf8")) as Partial<Shape>;
      if (j && typeof j === "object") {
        if (j.micPermissions && typeof j.micPermissions === "object") {
          for (const [k, v] of Object.entries(j.micPermissions)) if (v === "grant" || v === "deny") this.data.micPermissions[k] = v;
        }
        this.data.pcMusic = j.pcMusic === true;
      }
    } catch { /* missing/corrupt → defaults */ }
  }

  micPermission(uuid: string): MicPermission { return this.data.micPermissions[uuid] ?? "default"; }
  setMicPermission(uuid: string, p: MicPermission): void {
    if (p === "default") delete this.data.micPermissions[uuid]; else this.data.micPermissions[uuid] = p;
    this.save();
  }
  /** Every uuid with a non-default permission. */
  nonDefault(): [string, MicPermission][] { return Object.entries(this.data.micPermissions); }
  pcMusic(): boolean { return this.data.pcMusic; }
  setPcMusic(on: boolean): void { this.data.pcMusic = on; this.save(); }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf8");
      renameSync(tmp, this.file);
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
      console.error(`[phone-prefs] save failed: ${String(err)}`);
    }
  }
}
