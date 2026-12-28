import { resolveTheme, applyTheme, storedThemeChoice } from "./theme.js";
import { EmulatorView } from "./components/EmulatorView.js";
import { VersionSwitcher } from "./components/VersionSwitcher.js";
import { AppLibrary } from "./components/AppLibrary.js";
import { scheduleFaceThumb } from "./thumbCapture.js";
import { ChangelogModal } from "./components/ChangelogModal.js";
import { CaptureBar } from "./components/CaptureBar.js";
import { NavRail } from "./components/NavRail.js";
import { SettingsPane } from "./components/SettingsPane.js";
import { createPluginsPanel } from "./components/PluginsPanel.js";
import { showToast } from "./ui/toast.js";
import { openPluginLog } from "./pluginLog.js";
import { NAV_ITEMS } from "./navItems.js";
import type { PlatformId, LibraryEntry } from "../shared/types.js";
import { logoMark } from "./ui/logo.js";
import { getPlatform, PLATFORMS } from "../main/backend/emulatorRegistry.js";
import { detectHostTimezone, type TimeConfig } from "../main/backend/timeController.js";
import { setWsToken } from "./wsAuth.js";
import type {
  PluginListResult, PluginInstallResult, FixturesState, FixturesSaveResult, FormId, FormDrafts,
  MicSource, MicStatus, MicPermission, MicPermissionRow, MusicStatus, UpdateFlags, PhoneLinkStatus,
} from "../shared/phone.js";

interface StudioApi {
  initBackend(opts?: { prebootBoard?: string }): Promise<{ kind: string }>;
  wsToken(): Promise<string>;
  start(id: string): Promise<{ host: string; port: number; wsPath: string }>;
  stop(): Promise<unknown>;
  abort(): Promise<void>;
  install(pbwPath: string): Promise<unknown>;
  button(id: string, action?: string): Promise<unknown>;
  accelTap(): Promise<unknown>;
  // Backlight-free framebuffer screenshot. Resolves with the saved absolute path,
  // or null on ANY failure (renderer falls back to the canvas + backlight grab).
  screenshotFramebuffer(name: string): Promise<string | null>;
  pickDirectory(): Promise<string | null>;
  setCaptureDir(dir: string): Promise<void>;
  libAdd(pbwPath: string): Promise<string[]>;
  libList(): Promise<LibraryEntry[]>;
  libMove(path: string, toIndex: number): Promise<LibraryEntry[]>;
  thumbSave(uuid: string, png: Uint8Array): Promise<void>;
  libRemove(p: string): Promise<string[]>;
  libInstallAll(): Promise<{ failed: { path: string; error: string }[] } | undefined>;
  loadedList(): Promise<string[]>;
  loadedClear(platformId: string): Promise<unknown>;
  pathForFile(file: File): string;
  pickPbw(): Promise<string[]>;
  saveCapture(name: string, bytes: Uint8Array): Promise<string>;
  // v0.0.6 (Wave 1 preload): boot-progress notes, capture naming, backlight.
  onBootProgress(cb: (msg: string) => void): () => void;
  // v0.0.13 (Task H4): bridge-dead notifications from the health monitor.
  onBridgeDead(cb: (reason: string) => void): () => void;
  // v3.0.2 (Issue 3): emulator app-log stream.
  onAppLog(cb: (line: string) => void): () => void;
  getAppLogHistory(): Promise<string[]>;
  setLogCapture(on: boolean): Promise<void>;
  // v3.4.0 contract.
  pluginsList(): Promise<PluginListResult>;
  pluginsInstall(path: string): Promise<PluginInstallResult>;
  pluginsRemove(uuid: string): Promise<void>;
  pluginsOpenSettings(uuid: string): Promise<void>;
  clayOpenConfigPage(uuid: string): Promise<void>;
  fixturesGet(): Promise<FixturesState>;
  fixturesSaveForm<F extends FormId>(form: F, draft: FormDrafts[F] | null, baseRev: number, force?: boolean): Promise<FixturesSaveResult>;
  fixturesSaveAll(json: string, baseRev: number, force?: boolean): Promise<FixturesSaveResult>;
  onFixturesChanged(cb: (s: FixturesState) => void): () => void;
  micStart(src: MicSource): Promise<MicStatus>;
  micStop(): Promise<MicStatus>;
  micStatus(): Promise<MicStatus>;
  onMicStatus(cb: (s: MicStatus) => void): () => void;
  micPickWav(): Promise<string | null>;
  micPermissions(): Promise<MicPermissionRow[]>;
  micSetPermission(uuid: string, p: MicPermission): Promise<void>;
  musicSetEnabled(on: boolean): Promise<MusicStatus>;
  musicStatus(): Promise<MusicStatus>;
  onMusicStatus(cb: (s: MusicStatus) => void): () => void;
  phoneStatus(): Promise<PhoneLinkStatus>;
  phoneConnectUsb(serial?: string): Promise<PhoneLinkStatus>;
  phoneDisconnect(): Promise<PhoneLinkStatus>;
  phonePickAdb(): Promise<PhoneLinkStatus>;
  onPhoneStatus(cb: (s: PhoneLinkStatus) => void): () => void;
  updatesGet(): Promise<UpdateFlags>;
  updatesSeen(): Promise<void>;
  onUpdates(cb: (f: UpdateFlags) => void): () => void;
  nextCaptureName(base: string, ext: string): Promise<string>;
  captureReveal(file: string): Promise<void>;
  backlightAlways(on: boolean): Promise<void>;
  backlightCaptureHold(on: boolean): Promise<void>;
  backlightMethod(m: string): Promise<void>;
  backlightPulse(): Promise<void>;
  // v0.0.7: time control (Task 5) and background-throttling toggle (Task 7).
  getTimeConfig(): Promise<TimeConfig>;
  setTimeConfig(cfg: TimeConfig): Promise<void>;
  // v0.0.13: time-shim readiness — false means the legacy offset fallback is active.
  timeStatus(): Promise<{ shim: boolean; checked: boolean }>;
  setBackgroundThrottling(throttle: boolean): Promise<void>;
  // v0.0.8: timeline quick-view (Task 1).
  timelineQuickView(on: boolean): Promise<void>;
  // battery control (feat/battery-and-health).
  setBattery(percent: number, charging: boolean): Promise<void>;
  // health activation (feat/battery-and-health).
  activateHealth(): Promise<{ ok: boolean; status: number | null; detail: string }>;
  // simulated environment (Task 8).
  simGet(): Promise<import("../shared/simEnv.js").SimEnvConfig>;
  simSet(cfg: import("../shared/simEnv.js").SimEnvConfig): Promise<{ rebooted: boolean }>;
  // v0.0.13: Clay / per-app config (Task B). clayOpenWindow resolves with the
  // RAW still-percent-encoded close fragment ("" = cancelled).
  clayPhonesimPort(): Promise<number | null>;
  // `theme` is the app's chosen theme, so the config window's scrollbars match it.
  clayOpenWindow(url: string, theme?: "light" | "dark"): Promise<string>;
  // v3.0.3: Pebble SDK management. sdkInfo reports the active version + source;
  // sdkInstall opens a picker then installs ("Replace & persist", null = cancel);
  // sdkReset returns to the bundled SDK.
  sdkInfo(): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean }>;
  // SDK picker (v3.3.0): list = remote index merged with downloaded SDKs.
  sdkList(): Promise<import("../main/backend/sdkCatalog.js").SdkListResult>;
  sdkDownload(version: string): Promise<import("../main/backend/sdkCatalog.js").SdkListResult>;
  sdkCancelDownload(): Promise<void>;
  sdkUse(version: string): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean }>;
  sdkRemove(version: string): Promise<import("../main/backend/sdkCatalog.js").SdkListResult>;
  onSdkDownloadProgress(cb: (p: import("../main/backend/sdkDownload.js").DownloadProgress) => void): () => void;
  sdkInstall(mode?: "file" | "folder"): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean } | null>;
  sdkReset(): Promise<{ version: string; source: "custom" | "bundled"; fullLauncher: boolean }>;
  sdkPreviewFullLauncher(): Promise<{
    report: { applied: string[]; skippedNewer: string[]; skippedMissing: string[] };
    info: { version: string; source: "custom" | "bundled"; fullLauncher: boolean };
  }>;
  sdkApplyFullLauncher(opts?: { force?: boolean }): Promise<{
    report: { applied: string[]; skippedNewer: string[]; skippedMissing: string[] };
    info: { version: string; source: "custom" | "bundled"; fullLauncher: boolean };
    changed: boolean;
  }>;
  sdkRevertFullLauncher(): Promise<{
    reverted: string[];
    info: { version: string; source: "custom" | "bundled"; fullLauncher: boolean };
    changed: boolean;
  }>;
  // v1.0.0: app version + application-menu action subscription.
  appVersion(): Promise<string>;
  onMenu(cb: (action: string) => void): () => void;
  // Task 11: language packs (native-Windows). Typed against the panel's seam so
  // the renderer interface and the LanguagePanel never drift.
  lang: import("./components/LanguagePanel.js").LangApiLike;
}

declare global {
  interface Window {
    studio: StudioApi;
  }
}

const themeMode = storedThemeChoice();
applyTheme(resolveTheme(themeMode));

const app = document.getElementById("app")!;
app.innerHTML = `
  <div class="app-backdrop" aria-hidden="true"></div>
  <div class="app-shell">
    <header class="cmdbar">
      <div class="cmdbar-brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="brand-name">Pebble Studio</span>
      </div>
      <div class="cmdbar-actions" id="cmdbar-actions"></div>
    </header>
    <div class="workspace">
      <div class="nav-rail-host" id="nav-rail-host"></div>
      <section class="stage-col" id="stage-col"></section>
      <aside class="inspector" id="inspector">
        <div class="inspector-pane" id="inspector-pane"></div>
      </aside>
    </div>
  </div>
`;
document.querySelector(".brand-mark")!.append(logoMark(22));

// Startup watch = an explicit, persistent preference (Settings → "Startup watch"),
// decoupled from the active watch: switching watches via the top combo no longer
// overwrites it, so the app always boots into the chosen startup watch. Migrate the
// pre-decoupling key (`pebble-studio:platform`, the last-used watch) as the initial
// default; fall back to Pebble Time 2 (emery) on first run / invalid value.
const storedStartup =
  localStorage.getItem("pebble-studio:startup-watch") ??
  localStorage.getItem("pebble-studio:platform");
const initialPlatform: PlatformId =
  PLATFORMS.some((p) => p.id === storedStartup) ? (storedStartup as PlatformId) : "emery";

// Boot mode: "manual" (default) loads a model's chrome idle with a Launch button;
// "auto" boots on selection. main.ts owns the live value so selectPlatform() and
// startup both consult it; the Settings toggle updates it via setBootMode().
type BootMode = "auto" | "manual";
let bootMode: BootMode =
  localStorage.getItem("pebble-studio:boot-mode") === "auto" ? "auto" : "manual";

const view = new EmulatorView();

// Non-system-time badge: keep it in sync with the time config. Registered BEFORE
// SettingsPane is constructed so we catch its startup dispatch (pushTimeConfig
// fires `pebble-studio:time-changed` once on construction).
const hostTz = detectHostTimezone();
window.addEventListener("pebble-studio:time-changed", (e) => {
  const cfg = (e as CustomEvent).detail as TimeConfig | null;
  view.setTimeBadge(cfg, hostTz);
});

// Switch the ACTIVE (live) watch via the top combo. This is session-only and
// intentionally does NOT persist as the startup watch — the next launch still
// opens the watch chosen in Settings → "Startup watch". In manual mode this only
// morphs to the new chrome; in auto mode it boots.
function selectPlatform(id: PlatformId): void {
  switcher.value = id; // no-op set when the combo originated the change
  // Board-specific panes (Language) reload for the new board on this signal. The
  // top combo doesn't otherwise notify Settings (its sections are board-agnostic
  // except Language), so broadcast it here.
  window.dispatchEvent(new Event("pebble-studio:board-changed"));
  void view.show(id, { boot: bootMode === "auto" });
}

const switcher = new VersionSwitcher((id: PlatformId) => selectPlatform(id), initialPlatform);
let cancelThumb: () => void = () => {};
const library = new AppLibrary(
  () => switcher.value,
  (platformId: string) => view.reconnectAfterClear(platformId as PlatformId),
  () => view.isLive(),
  (entry: LibraryEntry) => {
    // Watchface thumbnails: capture the screen 2 s after a face reaches the front.
    // Only the newest schedule fires; a model switch mid-delay drops the capture.
    cancelThumb();
    const platformAtStart = switcher.value;
    cancelThumb = scheduleFaceThumb(entry, {
      stillRunning: (path) => library.runningPath === path,
      snapshot: async () => (switcher.value === platformAtStart ? view.snapshotPng() : null),
      save: (uuid, png) => window.studio.thumbSave(uuid, png),
      refresh: () => void library.refresh(),
    });
  },
);

// Application-menu wiring (v1.0.0): File → Install PBW / Clear Emulator reuse the
// AppLibrary flows; Help → What's New opens the changelog modal.
const changelogModal = new ChangelogModal(
  () => window.studio.appVersion(),
  () => window.studio.sdkInfo(), // re-queried each open → reflects the latest SDK upload/reset
);
// Disposer kept for the app lifetime (renderer is a singleton); stored rather
// than discarded so the subscription is explicit and test-cleanable.
const disposeMenu = window.studio.onMenu((action) => {
  if (action === "install-pbw") void library.pickAndInstall();
  else if (action === "clear-emulator") void library.clearEmulator();
  else if (action === "changelog") void changelogModal.open();
});
window.addEventListener("beforeunload", () => disposeMenu());
const captureBar = new CaptureBar(
  () => document.querySelector<HTMLElement>("#emu-screen"),
  () => getPlatform(switcher.value as PlatformId).round,
  () => switcher.value, // platform id (codename, e.g. "emery") for capture names
);
const settings = new SettingsPane(themeMode, initialPlatform, (id: PlatformId) => {
  // Settings → "Startup watch": persist the explicit startup preference only.
  // It does NOT switch the live watch (use the top combo for that).
  localStorage.setItem("pebble-studio:startup-watch", id);
}, {
  initialBootMode: bootMode,
  onBootModeChange: (mode: BootMode) => {
    bootMode = mode;
    localStorage.setItem("pebble-studio:boot-mode", mode);
  },
  // Diagnostics toggle (J): flip EmulatorView's overlay live when Settings changes.
  onDiagnosticsChange: (on: boolean) => view.setDiagnostics(on),
  // Applying sim weather reboots the emulator (to clear watchface fetch caches);
  // reconnect VNC afterwards, same as "Clear emulator". switcher is the live board.
  onWeatherRefreshReconnect: () => view.reconnectAfterClear(switcher.value as PlatformId),
  // Suppress the bridge-dead/auto-relaunch path while that backend reboot runs,
  // so the expected restart isn't mistaken for a crash (begin) and is re-armed if
  // no reboot occurred or the apply failed (end).
  onWeatherRefreshBegin: () => view.beginExternalReboot(),
  onWeatherRefreshEnd: () => view.endExternalReboot(),
  // SDK upload/reset swaps the active SDK; if the emulator is live the backend
  // tears it down, so relaunch it here to pick up the new SDK automatically.
  isEmuLive: () => view.isLive(),
  // A boot in flight counts too: sdk:use cancels it, and relaunchAfterSdkChange
  // boots the board again on the new SDK instead of leaving a BootAborted error.
  isEmuActive: () => view.isActive(),
  onSdkRelaunch: () => view.relaunchAfterSdkChange(),
  // Launch stays blocked while the backend swaps the SDK (no boot mid-swap).
  onSdkChangeBegin: () => view.beginSdkChange(),
  onSdkChangeEnd: () => view.endSdkChange(),
  // Task 11: the Language section scopes pack calls to the live board.
  getBoard: () => switcher.value,
});

// Command bar: the model picker controls the persistent live preview, so it
// stays in the top command bar. The theme toggle lives in the Settings pane.
document.getElementById("cmdbar-actions")!.appendChild(switcher.el);

// Stage column = the persistent live device (primary content).
document.getElementById("stage-col")!.appendChild(view.el);

// ── Right inspector: a single swappable pane driven by the nav rail ─────────
const pane = document.getElementById("inspector-pane")!;

function buildCard(title: string, body: HTMLElement): HTMLElement {
  const card = document.createElement("section");
  card.className = "card";
  const heading = document.createElement("h2");
  heading.className = "card-title type-body-strong";
  heading.textContent = title;
  card.append(heading, body);
  return card;
}

// #18: the Capture tab shows the capture bar with its Captures settings below.
const captureBody = document.createElement("div");
captureBody.append(captureBar.el, settings.capturesEl);

// "Open log" on a plugin row: jump to the Emulator tab and filter the app log to that
// plugin (by name or uuid). The log panel's "Clear filter" button undoes it.
const pluginsPanel = createPluginsPanel(window.studio, {
  openLog: (uuid, name) =>
    openPluginLog({ select: (id) => navRail.select(id), setLogFilter: (f) => view.setLogFilter(f), toast: showToast }, uuid, name),
  showEmulatorTab: () => navRail.select("emulator"),
});

const panes: Record<string, HTMLElement> = {
  apps: buildCard("Apps", library.el),
  plugins: buildCard("Plugins", pluginsPanel.el),
  capture: buildCard("Capture", captureBody),
  emulator: buildCard("Emulator", settings.emulatorEl),
  settings: buildCard("Settings", settings.el),
};

function showPane(id: string): void {
  const next = panes[id];
  if (!next) return;
  pane.replaceChildren(next);
  if (id === "plugins") void pluginsPanel.refresh();
  if (id === "settings") {
    // Opening Settings acknowledges the update flags: clear the dot now; the
    // resulting updates event confirms it.
    navRail.setDot("settings", false);
    void window.studio.updatesSeen().catch(() => {});
  }
}

const navRail = new NavRail(
  NAV_ITEMS,
  showPane,
  "apps",
);
document.getElementById("nav-rail-host")!.appendChild(navRail.el);
showPane(navRail.value);

// Update flags: the dot on the Settings rail icon, the "New" SDK row and the
// Language panel's Update button.
function applyUpdateFlags(f: UpdateFlags): void {
  navRail.setDot("settings", f.settingsDot && navRail.value !== "settings");
  settings.setUpdateFlags(f);
}
window.studio.onUpdates(applyUpdateFlags);
void window.studio.updatesGet().then(applyUpdateFlags).catch(() => {});

// First paint: the `app-enter` class gives the shell one plain opacity fade
// (see app.css); `prefers-reduced-motion` makes it instant. The class is dropped
// when the shell's own animation ends (not a child's bubbling animationend), so
// it stays a first-paint-only effect.
const shell = document.querySelector<HTMLElement>(".app-shell");
if (shell) {
  shell.classList.add("app-enter");
  const done = (e: AnimationEvent): void => {
    if (e.target !== shell) return;
    shell.classList.remove("app-enter");
    shell.removeEventListener("animationend", done);
  };
  shell.addEventListener("animationend", done);
}

async function init(): Promise<void> {
  // J (v0.0.6): restore the diagnostics flag into EmulatorView. Canonical truthy
  // value is the string "on" (matches EmulatorView's own startup reader).
  view.setDiagnostics(localStorage.getItem("pebble-studio:diagnostics") === "on");

  // Sync the persisted capture directory into main once (CaptureBar then saves
  // through it). Unset = main keeps its Downloads default. Not awaited: it runs
  // alongside initBackend instead of in front of it (nothing at startup captures).
  const storedCaptureDir = localStorage.getItem("pebble-studio:capture-dir");
  if (storedCaptureDir) {
    void window.studio.setCaptureDir(storedCaptureDir).catch((err: unknown) => {
      console.warn("[main] setCaptureDir on startup failed (ignored):", err);
    });
  }

  try {
    // Warm-standby pre-boot (Task 5): when enabled (default OFF, opt-in via
    // Settings), ask main to boot the startup watch in the background right after
    // provisioning so the first Launch attaches near-instantly. `switcher.value`
    // is the resolved startup watch here. Passing no board leaves main cold.
    const prebootEnabled = localStorage.getItem("pebble-studio:preboot-startup") === "true";
    // Patch 22: the watch screen and Clay need it before anything connects.
    setWsToken(await window.studio.wsToken().catch(() => null));
    const { kind } = await window.studio.initBackend(
      prebootEnabled ? { prebootBoard: switcher.value } : {},
    );
    view.setBackend(kind);
    await library.refresh();
    // Manual (default): load the chrome idle with a Launch button — do NOT boot.
    // Auto: boot the resolved startup watch.
    await view.show(switcher.value, { boot: bootMode === "auto" });
  } catch (err) {
    view.setBackend(null);
    console.error("backend init failed", err);
  }
}

void init();
