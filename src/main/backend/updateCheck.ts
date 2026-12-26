/**
 * Launch-time update flags: a newer SDK than any installed one, and newer
 * Core Devices language packs than the ones Studio installed. Runs once, quietly
 * (offline = no flags, no throw). Everything is injected so it is unit-testable.
 */
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import type { UpdateFlags } from "../../shared/phone.js";
import type { CatalogEntry } from "./languageController.js";
import { compareSdkVersions } from "./sdkCatalog.js";

export interface UpdateCheckDeps {
  sdkRemoteVersions: () => Promise<string[]>;
  sdkLocalVersions: () => Promise<string[]>;
  coreManifest: () => Promise<CatalogEntry[]>;
  installedPacks: () => Promise<Record<string, { locale: string; version: number }[]>>;
  /** `<userData>/updates-seen.json` — `{ lastSeen }`, written atomically. */
  seenFile: string;
  emit: (f: UpdateFlags) => void;
}

const max = (vs: string[]): string | null =>
  vs.length ? vs.reduce((a, b) => (compareSdkVersions(b, a) > 0 ? b : a)) : null;

export class UpdateCheck {
  private lastSeen: string | null = null;
  private cur: UpdateFlags = { newSdk: null, settingsDot: false, packUpdates: {} };

  constructor(private readonly deps: UpdateCheckDeps) {
    try {
      const j = JSON.parse(readFileSync(deps.seenFile, "utf8")) as { lastSeen?: unknown };
      if (typeof j?.lastSeen === "string") this.lastSeen = j.lastSeen;
    } catch { /* missing/corrupt → nothing seen */ }
  }

  flags(): UpdateFlags {
    return { newSdk: this.cur.newSdk, settingsDot: this.cur.settingsDot, packUpdates: { ...this.cur.packUpdates } };
  }

  async run(): Promise<UpdateFlags> {
    let newSdk: string | null = null;
    try {
      const [remote, local] = await Promise.all([this.deps.sdkRemoteVersions(), this.deps.sdkLocalVersions()]);
      const top = max(remote);
      if (top && local.length > 0 && local.every((v) => compareSdkVersions(top, v) > 0)) newSdk = top;
    } catch { /* offline → no SDK flag */ }

    let packUpdates = this.cur.packUpdates;
    try {
      const [manifest, installed] = await Promise.all([this.deps.coreManifest(), this.deps.installedPacks()]);
      const latest = new Map(manifest.map((e) => [e.isoLocal, e.version]));
      const next: Record<string, string[]> = {};
      for (const [board, rows] of Object.entries(installed)) {
        const locales = rows.filter((r) => (latest.get(r.locale) ?? 0) > r.version).map((r) => r.locale);
        if (locales.length) next[board] = locales;
      }
      packUpdates = next;
    } catch { /* offline → keep what we had */ }

    this.cur = { newSdk, settingsDot: newSdk !== null && newSdk !== this.lastSeen, packUpdates };
    this.fire();
    return this.flags();
  }

  /** The user opened Settings: clear the dot and remember this SDK as seen. */
  seen(): void {
    if (this.cur.newSdk !== null) {
      this.lastSeen = this.cur.newSdk;
      this.save();
    }
    this.cur = { ...this.cur, settingsDot: false };
    this.fire();
  }

  private fire(): void {
    try { this.deps.emit(this.flags()); } catch { /* a dead window must not break the check */ }
  }

  private save(): void {
    const tmp = `${this.deps.seenFile}.tmp-${Math.random().toString(36).slice(2)}`;
    try {
      writeFileSync(tmp, JSON.stringify({ lastSeen: this.lastSeen }), "utf8");
      renameSync(tmp, this.deps.seenFile);
    } catch (err) {
      try { rmSync(tmp, { force: true }); } catch { /* best-effort */ }
      console.error(`[updates] save failed: ${String(err)}`);
    }
  }
}
