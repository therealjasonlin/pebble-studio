import { contextBridge, ipcRenderer, webUtils } from "electron";
// Type-only import — erased at compile time, so the standalone esbuild preload
// bundle never pulls timeController code in at runtime.
import type { TimeConfig } from "./backend/timeController.js";
import type { SimEnvConfig } from "../shared/simEnv.js";
// Type-only — erased by esbuild, so the preload bundle never pulls the language
// controller / shared validate code in at runtime (mirrors the TimeConfig import).
import type { PackRef, Selection } from "./backend/languageController.js";
import type {
  LangCatalogResult,
  LangInstallResult,
  LangSideloadResult,
  LangActiveResult,
} from "./langIpc.js";
// Type-only (erased) — SDK picker payloads.
import type { SdkListResult } from "./backend/sdkCatalog.js";
import type { DownloadProgress as SdkDownloadProgress } from "./backend/sdkDownload.js";
// Type-only (erased) — v3.4.0 plugins/fixtures/mic/music/updates contract.
import type {
  PluginListResult, PluginInstallResult, FixturesState, FixturesSaveResult, FormId, FormDrafts,
  MicSource, MicStatus, MicPermission, MicPermissionRow, MusicStatus, UpdateFlags, PhoneLinkStatus,
} from "../shared/phone.js";

function onEvent<T>(channel: string, cb: (v: T) => void): () => void {
  const handler = (_e: unknown, v: T): void => cb(v);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const studio = {
  // Task 5: `prebootBoard` (when passed) asks main to warm-boot that board right
  // after provisioning so the first Launch attaches near-instantly. The renderer
  // passes it only when the "Pre-boot emulator on app start" setting is on.
  initBackend: (opts?: { prebootBoard?: string }): Promise<{ kind: string }> =>
    ipcRenderer.invoke("backend:init", opts),
  start: (id: string) => ipcRenderer.invoke("emu:start", id),
  // Patch 22: the per-launch token the emulator's websockets want from a browser page.
  wsToken: (): Promise<string> => ipcRenderer.invoke("emu:wsToken"),
  stop: () => ipcRenderer.invoke("emu:stop"),
  abort: (): Promise<void> => ipcRenderer.invoke("emu:abort"),
  install: (pbwPath: string) => ipcRenderer.invoke("emu:install", pbwPath),
  button: (id: string, action?: string) => ipcRenderer.invoke("emu:button", id, action),
  accelTap: () => ipcRenderer.invoke("emu:accelTap"),
  // Backlight-free framebuffer screenshot. Pass a capture filename; resolves with
  // the saved absolute path, or null on ANY failure (renderer then falls back to
  // the VNC-canvas + backlight grab).
  screenshotFramebuffer: (name: string): Promise<string | null> =>
    ipcRenderer.invoke("emu:screenshotFramebuffer", name),
  libAdd: (pbwPath: string) => ipcRenderer.invoke("lib:add", pbwPath),
  libList: () => ipcRenderer.invoke("lib:list"),
  libMove: (path: string, toIndex: number) => ipcRenderer.invoke("lib:move", path, toIndex),
  thumbSave: (uuid: string, png: Uint8Array) => ipcRenderer.invoke("thumb:save", uuid, png),
  libRemove: (p: string) => ipcRenderer.invoke("lib:remove", p),
  libInstallAll: () => ipcRenderer.invoke("lib:installAll"),
  loadedList: (): Promise<string[]> => ipcRenderer.invoke("loaded:list"),
  loadedClear: (platformId: string) => ipcRenderer.invoke("loaded:clear", platformId),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  pickPbw: (): Promise<string[]> => ipcRenderer.invoke("dialog:pickPbw"),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("dialog:pickDirectory"),
  setCaptureDir: (dir: string): Promise<void> => ipcRenderer.invoke("settings:setCaptureDir", dir),
  saveCapture: (name: string, bytes: Uint8Array): Promise<string> =>
    ipcRenderer.invoke("capture:save", name, bytes),
  nextCaptureName: (base: string, ext: string): Promise<string> =>
    ipcRenderer.invoke("capture:nextName", base, ext),
  captureReveal: (file: string): Promise<void> => ipcRenderer.invoke("capture:reveal", file),
  // Backlight keepalive toggles (Task K).
  backlightAlways: (on: boolean): Promise<void> =>
    ipcRenderer.invoke("emu:backlightAlways", on),
  backlightCaptureHold: (on: boolean): Promise<void> =>
    ipcRenderer.invoke("emu:backlightCaptureHold", on),
  backlightMethod: (m: string): Promise<void> =>
    ipcRenderer.invoke("emu:backlightMethod", m),
  backlightPulse: (): Promise<void> => ipcRenderer.invoke("emu:backlightPulse"),
  // Time control (Task 5).
  getTimeConfig: (): Promise<TimeConfig> => ipcRenderer.invoke("time:get"),
  setTimeConfig: (cfg: TimeConfig): Promise<void> => ipcRenderer.invoke("time:set", cfg),
  // Time-shim readiness (v0.0.13): false → legacy offset fallback limits apply.
  timeStatus: (): Promise<{ shim: boolean; checked: boolean }> => ipcRenderer.invoke("time:status"),
  timelineQuickView: (on: boolean): Promise<void> => ipcRenderer.invoke("emu:timelineQuickView", on),
  setBattery: (percent: number, charging: boolean): Promise<void> =>
    ipcRenderer.invoke("emu:battery", percent, charging),
  // Simulated location & weather (sim-env control file).
  simGet: (): Promise<SimEnvConfig> => ipcRenderer.invoke("sim:get"),
  simSet: (cfg: SimEnvConfig): Promise<{ rebooted: boolean }> => ipcRenderer.invoke("sim:set", cfg),
  activateHealth: (): Promise<{ ok: boolean; status: number | null; detail: string }> =>
    ipcRenderer.invoke("emu:activateHealth"),
  // Clay / AppConfig (Task B2). clayOpenWindow resolves with the RAW
  // still-percent-encoded close fragment ("" = cancelled).
  clayPhonesimPort: (): Promise<number | null> => ipcRenderer.invoke("clay:phonesimPort"),
  clayOpenWindow: (url: string, theme?: "light" | "dark"): Promise<string> =>
    ipcRenderer.invoke("clay:openWindow", url, theme),
  // Background-throttling toggle (Task 7). Pass false to keep full-speed when
  // unfocused (the default); pass true to allow Electron's normal throttling.
  setBackgroundThrottling: (throttle: boolean): Promise<void> =>
    ipcRenderer.invoke("app:setBackgroundThrottling", throttle),
  // Pebble SDK management (native-Windows). sdkInfo reports the active version +
  // source; sdkInstall opens a picker then installs the chosen SDK ("Replace &
  // persist"); sdkReset returns to the bundled SDK. install/reset resolve null
  // only when the user cancels the picker.
  sdkInfo: (): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean }> =>
    ipcRenderer.invoke("sdk:info"),
  // SDK picker: list merges the remote index with downloaded SDKs; download/use/
  // remove act on one version. use tears the emulator down (renderer relaunches).
  sdkList: (): Promise<SdkListResult> => ipcRenderer.invoke("sdk:list"),
  sdkDownload: (version: string): Promise<SdkListResult> => ipcRenderer.invoke("sdk:download", version),
  sdkCancelDownload: (): Promise<void> => ipcRenderer.invoke("sdk:cancelDownload"),
  sdkUse: (version: string): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean }> =>
    ipcRenderer.invoke("sdk:use", version),
  sdkRemove: (version: string): Promise<SdkListResult> => ipcRenderer.invoke("sdk:remove", version),
  onSdkDownloadProgress: (cb: (p: SdkDownloadProgress) => void): (() => void) => {
    const h = (_e: unknown, p: SdkDownloadProgress): void => cb(p);
    ipcRenderer.on("sdk:download-progress", h);
    return () => ipcRenderer.removeListener("sdk:download-progress", h);
  },
  sdkInstall: (mode?: "file" | "folder"): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean } | null> =>
    ipcRenderer.invoke("sdk:install", mode),
  sdkReset: (): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean }> =>
    ipcRenderer.invoke("sdk:reset"),
  // Toggle the full PebbleOS launcher on the active custom SDK (opt-in overlay).
  // apply returns a per-board report; revert returns the reverted boards. Both
  // return the refreshed SDK info.
  // Dry-run preview so the renderer can show its own themed dialog before deciding
  // whether to downgrade newer boards (force). No teardown, no mutation.
  sdkPreviewFullLauncher: (): Promise<{
    report: { applied: string[]; skippedNewer: string[]; skippedMissing: string[] };
    info: { version: string; source: "custom" | "bundled"; fullLauncher: boolean };
  }> => ipcRenderer.invoke("sdk:previewFullLauncher"),
  // `force` downgrades boards whose own firmware is newer than our launcher — the
  // renderer only sets it after an explicit user opt-in.
  sdkApplyFullLauncher: (opts?: { force?: boolean }): Promise<{
    report: { applied: string[]; skippedNewer: string[]; skippedMissing: string[] };
    info: { version: string; source: "custom" | "bundled"; fullLauncher: boolean };
    changed: boolean;
  }> => ipcRenderer.invoke("sdk:applyFullLauncher", opts),
  sdkRevertFullLauncher: (): Promise<{
    reverted: string[];
    info: { version: string; source: "custom" | "bundled"; fullLauncher: boolean };
    changed: boolean;
  }> => ipcRenderer.invoke("sdk:revertFullLauncher"),
  // Language packs (Task 10, native-Windows). catalog lists Rebble packs for the
  // active firmware; install/sideload apply a pack (resolving { language }/{ pack }
  // or a surfaced { error } string); active reports the watch's current language;
  // getSelection/setSelection persist the per-board choice re-asserted on boot. On
  // a non-native backend the handlers resolve a clear not-supported payload.
  lang: {
    catalog: (board: string): Promise<LangCatalogResult> =>
      ipcRenderer.invoke("lang:catalog", board),
    install: (board: string, ref: PackRef): Promise<LangInstallResult> =>
      ipcRenderer.invoke("lang:install", board, ref),
    resetEnglish: (board: string): Promise<LangInstallResult> =>
      ipcRenderer.invoke("lang:resetEnglish", board),
    sideload: (): Promise<LangSideloadResult> => ipcRenderer.invoke("lang:sideload"),
    active: (board: string): Promise<LangActiveResult> =>
      ipcRenderer.invoke("lang:active", board),
    getSelection: (board: string): Promise<Selection | null> =>
      ipcRenderer.invoke("lang:selection", board),
    setSelection: (board: string, sel: Selection | null): Promise<void> =>
      ipcRenderer.invoke("lang:setSelection", board, sel),
  },
  // App version (v1.0.0) — for the Help → What's New modal header.
  appVersion: (): Promise<string> => ipcRenderer.invoke("app:version"),
  // Subscribe to application-menu actions (v1.0.0). Returns a disposer.
  onMenu: (cb: (action: string) => void): (() => void) => {
    const handler = (_e: unknown, action: string): void => cb(action);
    ipcRenderer.on("menu:action", handler);
    return () => ipcRenderer.removeListener("menu:action", handler);
  },
  // Subscribe to boot-progress notes (Task J). Returns a disposer that removes
  // the listener.
  onBootProgress: (cb: (msg: string) => void): (() => void) => {
    const handler = (_e: unknown, msg: string): void => cb(msg);
    ipcRenderer.on("emu:boot-progress", handler);
    return () => ipcRenderer.removeListener("emu:boot-progress", handler);
  },
  // Subscribe to bridge-death notifications (Task H4). Returns a disposer that
  // removes the listener.
  onBridgeDead: (cb: (reason: string) => void): (() => void) => {
    const handler = (_e: unknown, reason: string): void => cb(reason);
    ipcRenderer.on("emu:bridge-dead", handler);
    return () => ipcRenderer.removeListener("emu:bridge-dead", handler);
  },
  // C4: main rebooted the running emulator itself (install bridge recovery):
  // "begin", then "end" with ok when the new stack is live. Returns a disposer.
  onBackendReboot: (cb: (e: { phase: "begin" | "end"; platform: string; ok?: boolean }) => void): (() => void) =>
    onEvent("emu:backend-reboot", cb),
  // Issue 3: emulator app-log stream. onAppLog subscribes to live lines (returns a
  // disposer); getAppLogHistory back-fills the panel when first opened.
  onAppLog: (cb: (line: string) => void): (() => void) => {
    const handler = (_e: unknown, line: string): void => cb(line);
    ipcRenderer.on("emu:app-log", handler);
    return () => ipcRenderer.removeListener("emu:app-log", handler);
  },
  getAppLogHistory: (): Promise<string[]> => ipcRenderer.invoke("emu:appLogHistory"),
  // Enable/disable the emulator app-log stream (driven by the Settings toggle). Off
  // by default so the stream never contends for the pypkjs bridge unless requested.
  setLogCapture: (on: boolean): Promise<void> => ipcRenderer.invoke("emu:logCapture", on),
  // v3.4.0 contract (handlers registered by later tasks).
  pluginsList: (): Promise<PluginListResult> => ipcRenderer.invoke("plugins:list"),
  pluginsInstall: (path: string): Promise<PluginInstallResult> => ipcRenderer.invoke("plugins:install", path),
  pluginsRemove: (uuid: string): Promise<void> => ipcRenderer.invoke("plugins:remove", uuid),
  pluginsOpenSettings: (uuid: string): Promise<void> => ipcRenderer.invoke("plugins:openSettings", uuid),
  clayOpenConfigPage: (uuid: string): Promise<void> => ipcRenderer.invoke("clay:openConfigPage", uuid),
  fixturesGet: (): Promise<FixturesState> => ipcRenderer.invoke("fixtures:get"),
  fixturesSaveForm: <F extends FormId>(
    form: F, draft: FormDrafts[F] | null, baseRev: number, force?: boolean,
  ): Promise<FixturesSaveResult> => ipcRenderer.invoke("fixtures:saveForm", form, draft, baseRev, force),
  fixturesSaveAll: (json: string, baseRev: number, force?: boolean): Promise<FixturesSaveResult> =>
    ipcRenderer.invoke("fixtures:saveAll", json, baseRev, force),
  onFixturesChanged: (cb: (s: FixturesState) => void): (() => void) => onEvent("fixtures:changed", cb),
  micStart: (src: MicSource): Promise<MicStatus> => ipcRenderer.invoke("mic:start", src),
  micStop: (): Promise<MicStatus> => ipcRenderer.invoke("mic:stop"),
  micStatus: (): Promise<MicStatus> => ipcRenderer.invoke("mic:status"),
  onMicStatus: (cb: (s: MicStatus) => void): (() => void) => onEvent("mic:status", cb),
  micPickWav: (): Promise<string | null> => ipcRenderer.invoke("mic:pickWav"),
  micPermissions: (): Promise<MicPermissionRow[]> => ipcRenderer.invoke("mic:permissions"),
  micSetPermission: (uuid: string, p: MicPermission): Promise<void> => ipcRenderer.invoke("mic:setPermission", uuid, p),
  musicSetEnabled: (on: boolean): Promise<MusicStatus> => ipcRenderer.invoke("music:setEnabled", on),
  musicStatus: (): Promise<MusicStatus> => ipcRenderer.invoke("music:status"),
  onMusicStatus: (cb: (s: MusicStatus) => void): (() => void) => onEvent("music:status", cb),
  phoneStatus: (): Promise<PhoneLinkStatus> => ipcRenderer.invoke("phone:status"),
  phoneConnectUsb: (serial?: string): Promise<PhoneLinkStatus> => ipcRenderer.invoke("phone:connectUsb", serial),
  phoneDisconnect: (): Promise<PhoneLinkStatus> => ipcRenderer.invoke("phone:disconnect"),
  phonePickAdb: (): Promise<PhoneLinkStatus> => ipcRenderer.invoke("phone:pickAdb"),
  onPhoneStatus: (cb: (s: PhoneLinkStatus) => void): (() => void) => onEvent("phone:status", cb),
  updatesGet: (): Promise<UpdateFlags> => ipcRenderer.invoke("updates:get"),
  updatesSeen: (): Promise<void> => ipcRenderer.invoke("updates:seen"),
  onUpdates: (cb: (f: UpdateFlags) => void): (() => void) => onEvent("updates:changed", cb),
};

contextBridge.exposeInMainWorld("studio", studio);

export type StudioApi = typeof studio;
