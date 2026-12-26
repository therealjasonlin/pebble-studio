import type { PbwInfo } from "../../shared/types.js";
import type { PluginInstallResult, PluginKind, PluginListResult, PluginRow } from "../../shared/phone.js";
import type { RunResult } from "./BackendDriver.js";
import type { PluginLibrary } from "../pluginLibrary.js";
import { pluginsListCmd, pluginsRemoveCmd } from "./pebbleCli.js";

export const NOT_A_PLUGIN = "This .pbw doesn't contain a plugin. Add watchfaces and apps in Apps.";
export const WATCHAPP_WITH_PLUGIN = "This .pbw is a watchapp with a plugin. Add it in Apps; its plugin shows up here.";
export const NEED_EMULATOR = "Start the emulator to install a plugin.";
export const APP_PLUGIN_HINT = "Remove the app in Apps to remove its plugin";

type ParsedRow = Omit<PluginRow, "inLibrary" | "bundledWith">;

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const KINDS: Record<string, PluginKind> = { plugin: "plugin", app: "app", builtin: "builtin" };
const TEXT_KINDS: Record<string, PluginKind> = { plugin: "plugin", "watchapp's plugin": "app", "built in": "builtin" };

function fromJson(v: unknown): ParsedRow[] {
  if (!Array.isArray(v)) return [];
  const out: ParsedRow[] = [];
  for (const r of v as any[]) {
    if (!r || typeof r.uuid !== "string" || !KINDS[r.kind]) continue;
    out.push({
      uuid: r.uuid,
      name: typeof r.name === "string" ? r.name : r.uuid,
      kind: KINDS[r.kind],
      sources: strs(r.sources),
      actions: strs(r.actions),
      permissions: strs(r.permissions),
      configurable: r.configurable === true,
    });
  }
  return out;
}

/** The `pebble plugins list` text: `name  uuid  (kind)` then indented `sources:` / `actions:` lines. */
function fromText(stdout: string): ParsedRow[] {
  const out: ParsedRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const head = /^(\S.*?)\s{2}([0-9a-fA-F-]{8,})\s{2}\((plugin|watchapp's plugin|built in)\)\s*$/.exec(line);
    if (head) {
      out.push({ uuid: head[2], name: head[1], kind: TEXT_KINDS[head[3]], sources: [], actions: [], permissions: [], configurable: false });
      continue;
    }
    const list = /^\s+(sources|actions):\s*(.*)$/.exec(line);
    const last = out[out.length - 1];
    if (list && last) last[list[1] as "sources" | "actions"] = list[2].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return out;
}

/** Tolerant of log lines before the JSON; falls back to the CLI's text format. */
export function parsePluginList(stdout: string): ParsedRow[] {
  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith("[")) continue;
    const text = lines.slice(i).join("\n");
    for (let end = text.lastIndexOf("]"); end > 0; end = text.lastIndexOf("]", end - 1)) {
      try {
        return fromJson(JSON.parse(text.slice(0, end + 1)));
      } catch {
        /* try a shorter slice */
      }
    }
  }
  return fromText(stdout);
}

export interface PluginControllerDeps {
  runPebble: (args: string[]) => Promise<RunResult>;
  install: (pbw: string) => Promise<void>;
  library: PluginLibrary;
  readInfo: (pbw: string) => Promise<PbwInfo>;
  isRunning: () => boolean;
  appNames: () => Map<string, string>;
  /** Apps-library pbw paths, read for permissions/configurable of kind "app" rows. */
  appPaths?: () => string[];
  /** Called after an install (and after reinstallAll finishes): the host re-asserts watch time here. */
  afterInstall?: () => void;
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0].trim();

export class PluginController {
  constructor(private readonly deps: PluginControllerDeps) {}

  private async listRaw(): Promise<ParsedRow[]> {
    const r = await this.deps.runPebble(pluginsListCmd().args);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "pebble plugins list failed").split("\n")[0].trim());
    return parsePluginList(r.stdout);
  }

  async list(): Promise<PluginListResult> {
    const running = this.deps.isRunning();
    if (!running) return { rows: [], running: false };
    let parsed: ParsedRow[];
    try {
      parsed = await this.listRaw();
    } catch (e) {
      return { rows: [], running, error: firstLine(e) };
    }
    const names = this.deps.appNames();
    // The CLI list carries no permissions/settings flag: fill them from the library pbws.
    const libInfo = new Map<string, PbwInfo>();
    const appInfo = new Map<string, PbwInfo>();
    for (const p of this.deps.appPaths?.() ?? []) {
      try {
        const info = await this.deps.readInfo(p);
        if (info.uuid) appInfo.set(info.uuid, info);
      } catch {
        /* stale Apps entry: no extra detail */
      }
    }
    for (const p of this.deps.library.list()) {
      try {
        const info = await this.deps.readInfo(p);
        if (info.uuid) libInfo.set(info.uuid, info);
      } catch {
        /* a stale library entry just has no extra detail */
      }
    }
    const rows = parsed.map((r): PluginRow => {
      const info = (r.kind === "app" ? appInfo : libInfo).get(r.uuid)?.plugin;
      const row: PluginRow = {
        ...r,
        permissions: r.permissions.length ? r.permissions : info?.permissions ?? [],
        configurable: r.configurable || info?.configurable === true,
        inLibrary: r.kind !== "app" && libInfo.has(r.uuid),
      };
      if (r.kind === "app") {
        const n = names.get(r.uuid);
        if (n) row.bundledWith = n;
      }
      return row;
    });
    return { rows, running };
  }

  async install(pbwPath: string): Promise<PluginInstallResult> {
    let info: PbwInfo;
    try {
      info = await this.deps.readInfo(pbwPath);
    } catch (e) {
      return { ok: false, error: firstLine(e) };
    }
    if (!info.plugin) return { ok: false, error: NOT_A_PLUGIN };
    if (!info.pluginOnly) return { ok: false, error: WATCHAPP_WITH_PLUGIN };
    if (!this.deps.isRunning()) return { ok: false, error: NEED_EMULATOR };
    try {
      await this.deps.install(pbwPath);
    } catch (e) {
      return { ok: false, error: firstLine(e) };
    }
    this.deps.library.add(pbwPath);
    this.deps.library.noteUuid(pbwPath, info.uuid);
    this.deps.afterInstall?.();
    return { ok: true, name: info.name };
  }

  async remove(uuid: string): Promise<void> {
    const row = (await this.listRaw()).find((r) => r.uuid === uuid);
    if (row?.kind === "app") throw new Error(APP_PLUGIN_HINT);
    // Only a uuid pebble itself listed reaches its argv: a renderer value like
    // "--help" would otherwise be parsed as a pebble-tool option. Not installed →
    // nothing to remove from the emulator; still drop it from the library below.
    if (row) {
      const r = await this.deps.runPebble(pluginsRemoveCmd(row.uuid).args);
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "pebble plugins remove failed").split("\n")[0].trim());
    }
    // Drop it from the library too, so it isn't reinstalled next boot.
    for (const p of this.deps.library.list()) {
      try {
        if ((await this.deps.readInfo(p)).uuid === uuid) this.deps.library.remove(p);
      } catch {
        /* unreadable entry: leave it */
      }
    }
  }

  async reinstallAll(isCancelled: () => boolean = () => false): Promise<void> {
    let any = false;
    for (const p of this.deps.library.list()) {
      if (isCancelled()) return;
      try {
        await this.deps.install(p);
        any = true;
      } catch (e) {
        console.error(`[plugins] reinstall of ${p} failed: ${firstLine(e)}`);
      }
    }
    if (any && !isCancelled()) {
      try {
        this.deps.afterInstall?.();
      } catch {
        /* non-fatal */
      }
    }
  }
}

/** Fire-and-forget post-live hook, like kickLangReassert: never throws, never awaited. */
export function kickPluginReassert(
  get: () => PluginController | null,
  log: (m: string) => void = () => {},
  isCancelled: () => boolean = () => false,
): void {
  void (async () => {
    await get()?.reinstallAll(isCancelled);
  })().catch((e) => log(`[plugins] reinstall kick failed: ${String(e)}`));
}
