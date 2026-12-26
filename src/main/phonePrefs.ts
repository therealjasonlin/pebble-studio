import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import type { MicPermission } from "../shared/phone.js";
import { normalizeUuid } from "./micPermissions.js";

interface Shape { micPermissions: Record<string, MicPermission>; pcMusic: boolean; adbPath: string | null }

/** `<userData>/phone-prefs.json`: per-app mic permission, the PC-music toggle, the chosen adb.exe. Atomic writes. */
export class PhonePrefs {
  private data: Shape = { micPermissions: Object.create(null) as Record<string, MicPermission>, pcMusic: false, adbPath: null };

  constructor(private readonly file: string) {
    try {
      const j = JSON.parse(readFileSync(file, "utf8")) as Partial<Shape>;
      if (j && typeof j === "object") {
        if (j.micPermissions && typeof j.micPermissions === "object") {
          for (const [k, v] of Object.entries(j.micPermissions)) { const u = normalizeUuid(k); if (u && (v === "grant" || v === "deny")) this.data.micPermissions[u] = v; }
        }
        this.data.pcMusic = j.pcMusic === true;
        this.data.adbPath = typeof j.adbPath === "string" && j.adbPath ? j.adbPath : null;
      }
    } catch { /* missing/corrupt → defaults */ }
  }

  micPermission(uuid: string): MicPermission {
    const u = normalizeUuid(uuid);
    return (u && Object.hasOwn(this.data.micPermissions, u) ? this.data.micPermissions[u] : undefined) ?? "default";
  }
  setMicPermission(uuid: string, p: MicPermission): void {
    const u = normalizeUuid(uuid);
    if (!u) throw new Error("invalid uuid");
    if (p === "default") delete this.data.micPermissions[u]; else this.data.micPermissions[u] = p;
    this.save();
  }
  /** Every uuid with a non-default permission. */
  nonDefault(): [string, MicPermission][] { return Object.entries(this.data.micPermissions) as [string, MicPermission][]; }
  pcMusic(): boolean { return this.data.pcMusic; }
  setPcMusic(on: boolean): void { this.data.pcMusic = on; this.save(); }
  /** The adb.exe the user picked, or null (auto-detect from PATH / the Android SDK). */
  adbPath(): string | null { return this.data.adbPath; }
  setAdbPath(p: string | null): void { this.data.adbPath = p || null; this.save(); }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ ...this.data, micPermissions: { ...this.data.micPermissions } }, null, 2), "utf8");
      renameSync(tmp, this.file);
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
      console.error(`[phone-prefs] save failed: ${String(err)}`);
    }
  }
}
