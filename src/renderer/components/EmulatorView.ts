import type { PlatformId, ButtonId } from "../../shared/types.js";
import type { PhoneLinkStatus } from "../../shared/phone.js";
import { FINISHES, frameModel, frameSvg, pusherRect, resolveFinish, type FrameModel } from "../chrome/frames.js";
import { loadFinish, saveFinish, migrateBezel } from "../chrome/finishStore.js";
import { frameLayout, fitCaseScale } from "../chrome/frameLayout.js";
import { isBlankFrame } from "../thumbCapture.js";
import { reducedMotion } from "../ui/motion.js";
import { icon, type IconName } from "../ui/icons.js";
import { button, type UiButton } from "../ui/button.js";
import { segmented, type Segmented } from "../ui/segmented.js";
import { BOOT_STEP_LABELS, bootStepFor, formatStepTime, type BootStep } from "./bootSteps.js";
import { statusDot, type Status } from "../ui/statusDot.js";
import { attachTooltip } from "../ui/tooltip.js";
import { BACKLIGHT_ALWAYS_EVENT, loadBacklightAlways, setBacklightAlways } from "../backlightPref.js";
import { getPlatform, PLATFORMS } from "../../main/backend/emulatorRegistry.js"; // pure module, bundled by Vite
import { switchDirection, switchKeyframes } from "./switchMotion.js";
import { connectVnc, type VncHandle } from "../vncClient.js";
import { loadBindings, resolveAction, type Bindings } from "../keybindings.js";
import { RATE_MULT, type TimeConfig } from "../../main/backend/timeController.js";
import { SessionLog, BOOT_NOTE_SEP } from "../sessionLog.js";
import { applySunlightLut } from "../sunlightLut.js";
import {
  shouldRunLiveSunlight,
  LIVE_SUNLIGHT_KEY,
  LIVE_SUNLIGHT_EVENT,
  hideCanvasForSunlightOverlay,
  restoreCanvasFromSunlightOverlay,
} from "../liveSunlight.js";

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
/** Format hours/minutes as 12h "h:mm AM/PM" (default) or 24h "HH:MM". */
function fmtHM(h: number, m: number, hour24: boolean): string {
  const mm = String(m).padStart(2, "0");
  if (hour24) return `${String(h).padStart(2, "0")}:${mm}`;
  const ap = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${ap}`;
}

/** Best-effort short message from an unknown thrown value (for the session log). */
function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

const DIAGNOSTICS_KEY = "pebble-studio:diagnostics";
/** When "true", auto-reboot the emulator on a bridge crash (SettingsPane writes this). */
const AUTO_RELAUNCH_KEY = "pebble-studio:auto-relaunch";
const EMU_LOGS_KEY = "pebble-studio:emu-logs";
const EMU_LOGS_EVENT = "pebble-studio:emu-logs-changed";
const EMU_LOGS_CAP = 2000; // mirror the main-side AppLogStream cap
/** Emulator lifecycle state for the live preview. */
export type EmuState = "stopped" | "booting" | "live" | "stopping" | "unresponsive";

/**
 * Decide whether reconnectAfterClear should actually rewire the VNC canvas.
 * Pure + unit-tested.
 *   - Always need a current platform (nothing to reconnect to otherwise).
 *   - If WE drove the reboot externally (weather refresh), bridge-dead was
 *     suppressed for its duration, so `state` stayed "live" and we reconnect
 *     regardless of the exact state — guarding against a stray transition that
 *     would otherwise leave the canvas black.
 *   - Otherwise (the "Clear emulator" path) only reconnect a live/unresponsive
 *     emulator; a stopped/booting one is mid-lifecycle and owns its own canvas.
 */
export function shouldReconnectAfterReboot(
  wasExternalReboot: boolean,
  state: EmuState,
  hasCurrentPlatform: boolean,
): boolean {
  if (!hasCurrentPlatform) return false;
  if (wasExternalReboot) return true;
  return state === "live" || state === "unresponsive";
}

/**
 * Decide whether a `show()` call is a redundant re-selection of the board that is
 * already the active one, and therefore a no-op (no teardown, no reboot). True
 * only when the requested platform matches the current one AND that emulator is
 * either already `live` or has a boot in flight (`booting`) — re-selecting it
 * would otherwise force-close a perfectly good backend, or fire a duplicate boot.
 * A `stopped`/`stopping`/`unresponsive` same-board select is NOT skipped: those
 * are relaunch/recovery requests that must fall through to the normal boot path.
 * (Only model-selection and startup call `show()`; explicit Relaunch/retry and
 * the weather-apply reboot drive `boot()`/`reconnectAfterClear()` directly, so
 * they are never suppressed by this guard.)
 */
export function shouldSkipReselect(
  currentPlatform: PlatformId | null,
  requestedPlatform: PlatformId,
  state: EmuState,
): boolean {
  if (currentPlatform !== requestedPlatform) return false;
  return state === "live" || state === "booting";
}

/**
 * Decide which action-button GROUPS should draw their leading divider, given each
 * group's vertical offset (offsetTop). A divider sits BETWEEN two groups, so it's
 * only wanted when a group shares a row with the one before it. The first group
 * never has a leading divider; any group that wrapped onto a new row (its top
 * differs from the previous group's) drops its divider since it's now at a row
 * start. Pure + unit-tested; the DOM caller toggles a class from this result.
 */
export function actionDividerFlags(groupTops: number[]): boolean[] {
  return groupTops.map((top, i) => i > 0 && top === groupTops[i - 1]);
}
/**
 * Max consecutive auto-relaunches before falling back to the manual "Relaunch"
 * button. The bridge crash is an upstream pypkjs fragility (see
 * bridge-crash-root-cause): if it dies again and again within a short window we
 * stop auto-rebooting so the app can't thrash in a relaunch loop.
 */
const AUTO_RELAUNCH_CAP = 2;
/**
 * If the emulator stays live this long after an auto-relaunch, the run counts as
 * "recovered" and the consecutive-crash budget resets — so an occasional crash
 * hours apart always gets a fresh set of auto-recovery attempts.
 */
const AUTO_RELAUNCH_HEALTHY_MS = 45_000;

export { fitScale } from "../chrome/fitScale.js";

/**
 * The renderer's StudioApi (declared in main.ts, owned by Wave 2b) doesn't yet
 * list the v0.0.6 boot-progress channel that the preload exposes. Until Wave 2b
 * extends that interface, narrow `window.studio` to the extra method at the call
 * site via this typed accessor — no change to main.ts required.
 */
interface BootProgressApi {
  onBootProgress(cb: (msg: string) => void): () => void;
  onBridgeDead(cb: (reason: string) => void): () => void;
  /** Main rebooted the emulator on its own (install bridge recovery). */
  onBackendReboot?(cb: (e: BackendRebootEvent) => void): () => void;
}
/** A main-process reboot of the running emulator: "begin", then "end" (ok when it is back). */
export interface BackendRebootEvent { phase: "begin" | "end"; platform: string; ok?: boolean }
function studioBootProgress(): BootProgressApi {
  return window.studio as unknown as BootProgressApi;
}

type ZoomLevel = "1" | "1.5" | "2" | "3" | "fit";
const ZOOM_KEY = "pebble-studio:emu-zoom";

const FINISH_EVENT = "pebble-studio:finish-changed";
const HIT_IDS: readonly ButtonId[] = ["back", "up", "select", "down"];
/** How far a pressed button moves into the case, toward the screen (px). */
const PRESS_SHIFT_PX = 3;
/** The watch picker's model order (it renders PLATFORMS): sets a switch's slide direction. */
const PICKER_ORDER: readonly PlatformId[] = PLATFORMS.map((p) => p.id);
/** Screen-host classes: the glass sweep while a watch wakes, then the one-shot power-on reveal. */
const WAKING_CLASS = "emu-screen--waking";
const REVEAL_CLASS = "emu-screen--reveal";
const REVEAL_ANIMATION = "emu-power-reveal";

/** Style px value rounded to 2 decimals (frame rects carry float noise like -52.00000000000001). */
const px = (n: number): string => `${Math.round(n * 100) / 100}px`;

/** Minimum hit area for the watch buttons (constraints: hit targets at least 24 px). */
const MIN_HIT_PX = 24;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Absolutely place `el` at a stage/layer-relative box. */
function place(el: HTMLElement, b: { left: number; top: number; w: number; h: number }): void {
  el.style.left = px(b.left);
  el.style.top = px(b.top);
  el.style.width = px(b.w);
  el.style.height = px(b.h);
}

/** The 3 px a pressed button moves into the case, toward the screen: square right-side
 *  buttons move left, Back moves right; round pushers move along their inward radial
 *  (clock angle as in frames.ts, a = deg - 90). */
function pressShift(p: PlatformId, m: FrameModel, id: ButtonId): [number, number] {
  const pusher = m.round ? pusherRect(p, id) : null;
  if (pusher) {
    const a = (pusher.clockDeg - 90) * Math.PI / 180;
    return [-Math.cos(a) * PRESS_SHIFT_PX, -Math.sin(a) * PRESS_SHIFT_PX];
  }
  return [id === "back" ? PRESS_SHIFT_PX : -PRESS_SHIFT_PX, 0];
}

/** Unit vector pointing away from the screen for a button (the reverse of pressShift). */
function outward(p: PlatformId, m: FrameModel, id: ButtonId): [number, number] {
  const [dx, dy] = pressShift(p, m, id);
  return [-dx / PRESS_SHIFT_PX, -dy / PRESS_SHIFT_PX];
}

/**
 * Emulator panel: a watch "stage" hosting the SVG watch frame (frames.ts) with the
 * live noVNC display inside its glass, four hit buttons over the drawn buttons,
 * plus tap/shake accelerometer action buttons.
 *
 * D1: Fully stops the current emulator before switching platforms.
 * D2: Relaunch + Force-close lifecycle buttons.
 * C2: Zoom / resize control (1×, 1.5×, 2×, 3×).
 */
export class EmulatorView {
  readonly el: HTMLElement;
  /** The noVNC container (#emu-screen). Fills `screenFrame`; never re-created. */
  private readonly screenHost: HTMLElement;
  /** `.emu-screen-host`: sits exactly over the frame's glass, screen size × scale. */
  private readonly screenFrame: HTMLElement;
  private readonly status: HTMLElement;
  /** Badge surfacing a non-system time config (frozen/accelerated/non-host-tz/custom). */
  private readonly timeBadge: HTMLElement;
  private readonly caption: HTMLElement;
  private readonly captionName: HTMLElement;
  private readonly captionSpec: HTMLElement;
  /** The caption's flat status dot plus word (Running, Starting, Stopped, Error). */
  private readonly statusUi: { el: HTMLElement; set(s: Status): void };
  /** Removes the caption tooltip that names the active backend. */
  private backendTipDispose: (() => void) | null = null;
  /** The last boot attempt failed (caption says Error until the next attempt). */
  private launchFailed = false;
  /** The last boot was cancelled by the main process (BootAborted, e.g. an SDK
   * switch), not a failure: relaunchAfterSdkChange() boots it again. */
  private bootAborted = false;
  /** SDK changes in flight (begin/endSdkChange). Launch is blocked meanwhile. */
  private sdkChangeDepth = 0;
  /** bootGen when the current SDK change began: a later boot already targets the new SDK. */
  private sdkChangeBootGen = 0;
  /** Boot stepper overlay (inside the glass): the four step rows, the bar and their bookkeeping. */
  private readonly bootEl: HTMLElement;
  private readonly bootRows: HTMLElement[] = [];
  private readonly bootFill: HTMLElement;
  private bootStep: BootStep = 0;
  private bootStepStartedAt = 0;
  private readonly bootStepMs: number[] = [];
  private installCount = 0;
  /** True from "live" until libInstallAll() settles, with apps to install: keeps the stepper on its last step. */
  private installing = false;
  /** Failure notice (inside the glass): plain-word message, error detail and a Relaunch button. */
  private readonly noticeEl: HTMLElement;
  private readonly noticeMsg: HTMLElement;
  private readonly noticeDetail: HTMLElement;
  private lastFailDetail = "";
  /** Finish row under the caption: one swatch per finish of the current model, then its name. */
  private readonly finishSwatches: HTMLElement;
  private readonly finishName: HTMLElement;
  /** The platform the finish row's swatches were built for. */
  private finishRowFor: PlatformId | null = null;
  /** Zoom segmented control (top-right of the stage). Built once: it has no destroy(). */
  private readonly zoomSeg: Segmented<ZoomLevel>;
  private readonly relaunchUi: UiButton;
  /** Removes the Relaunch tooltip; it is re-attached when the label changes. */
  private relaunchTipDispose: (() => void) | null = null;
  private readonly relaunchBtn: HTMLButtonElement;
  private readonly forceCloseBtn: HTMLButtonElement;
  private readonly tapBtn: HTMLButtonElement;
  private readonly shakeBtn: HTMLButtonElement;
  private readonly timelineBtn: HTMLButtonElement;
  private readonly backlightBtn: HTMLButtonElement;
  private timelinePeek = false;
  /** `.emu-stage`: clips the frame (straps fade at its edges); scrolls when the case is too big. */
  private readonly stage: HTMLElement;
  /** `.emu-viewport`: the stage's scrollable content box; holds the clip, the screen host and the hits. */
  private readonly viewport: HTMLElement;
  /** `.emu-frame-clip`: holds only the frame layer and carries the strap-fade mask. */
  private readonly frameClip: HTMLElement;
  /** `.emu-hits`: unmasked box over the layer (same left/top/size) holding the hit buttons. */
  private readonly hits: HTMLElement;
  /** The four persistent hit buttons (children of `hits`). */
  private readonly buttonEls: HTMLButtonElement[] = [];
  /** platform@scale the stage scroll was last centred for (re-centre only when it changes). */
  private scrollCentredFor = "";
  /** Current zoom level; "fit" sizes the case to the stage (re-run on stage resize). */
  private zoom: ZoomLevel = "1";
  /** The scale last applied (CSS px per emulator px). Kept when Fit can't measure. */
  private scale = 1;
  /** Always-on observer: re-lays the frame out (and re-fits under Fit) as the stage resizes. */
  private stageObserver: ResizeObserver | null = null;
  /** The `.emu-layer` currently mounted, and the model + platform it draws. */
  private layer: HTMLElement | null = null;
  private layerModel: FrameModel | null = null;
  private layerPlatform: PlatformId | null = null;
  /** The platform the frame should show (may run ahead of layerPlatform mid-switch). */
  private framePlatform: PlatformId | null = null;
  /** The finish key drawn on the mounted layer. */
  private finishKey = "";
  /** True while the old layer's fade-out runs; the latest framePlatform is built after it. */
  private swapping = false;
  /** The waking sweep was asked for; it is held back while the old layer slides out. */
  private wakingWanted = false;
  /** The action-button row; watched so group dividers update when buttons wrap. */
  private readonly actionsRow: HTMLElement;
  /** The logical button groups (Tap/Shake, Timeline/Backlight, Relaunch/Force-close). */
  private readonly actionGroups: HTMLElement[];
  /** Always-on observer: recomputes which groups draw a divider as the row wraps. */
  private actionsObserver: ResizeObserver | null = null;
  private vnc: VncHandle | null = null;
  /** The platform currently running (or last attempted). null = nothing booted yet. */
  private currentPlatform: PlatformId | null = null;
  /**
   * Lifecycle state machine (v0.0.5). `stopped` = chrome idle, Launch shown;
   * `booting` = a start() is in flight; `live` = VNC connected; `stopping` =
   * a stop/abort is in flight. Drives button labels/enablement and gates IPC.
   */
  private state: EmuState = "stopped";
  /**
   * v3.6.0: a Launch clicked while the old watch is still stopping. At most one;
   * the latest pick wins. Booted when the newest stop finishes, cleared by Stop
   * (forceClose) and by any boot that starts first.
   */
  private pendingLaunch: { platform: PlatformId } | null = null;
  /** The model switch whose stop is in flight (the newest pick), null otherwise.
   *  `cancelled` = Stop was clicked meanwhile: the switch only loads the chrome, never boots. */
  private switching: { platform: PlatformId; cancelled: boolean } | null = null;
  /** stopEmulator() calls still awaiting the backend, and a counter naming the newest. */
  private stopsInFlight = 0;
  private stopGen = 0;
  /**
   * Monotonic boot generation. Each boot captures the current gen; force-close
   * (and each new boot) increments it. A boot's start() goes `live` ONLY if its
   * gen is still current when it resolves — otherwise it bails silently. This is
   * what lets force-close take effect immediately even though a backend start()
   * promise may still be settling.
   */
  private bootGen = 0;
  /**
   * The VNC endpoint returned by the last successful boot's start(). Cached so an
   * external-reboot reconnect (reconnectAfterClear) reuses the real endpoint
   * instead of assuming the backend's pinned host/port (this project has a
   * documented history of port 6080 conflicts). null until the first boot.
   */
  private lastEp: { host: string; port: number; wsPath: string } | null = null;

  /** Current keyboard bindings (I-runtime); re-read on the change event. */
  private bindings: Bindings = loadBindings();
  /** Bound keydown handler so it can be added/removed against `window`. */
  private readonly onKeyDown = (e: KeyboardEvent): void => this.handleKeyDown(e);
  /** Listeners re-reading bindings / diagnostics flag on Settings changes. */
  private readonly onBindingsChanged = (): void => { this.bindings = loadBindings(); };
  private readonly onDiagnosticsChanged = (): void => {
    this.setDiagnostics(localStorage.getItem(DIAGNOSTICS_KEY) === "on");
  };

  /** Diagnostics overlay (J-runtime): created lazily, surfaces FPS + boot notes. */
  private diagnostics = false;
  /** Whether the diagnostics panel body is expanded. Collapsed by default. */
  private diagExpanded = false;
  /** Collapsible diagnostics panel parts. */
  private readonly diagEl: HTMLElement;
  private readonly diagSummary: HTMLElement;
  private readonly diagBody: HTMLElement;
  private readonly diagLog: HTMLElement;
  private readonly diagToggle: HTMLButtonElement;
  private readonly diagCopyBtn: HTMLButtonElement;
  /** Disposer for the boot-progress subscription (active for diagnostics). */
  private bootProgressDispose: (() => void) | null = null;
  /** Disposer for the bridge-dead subscription (always active). */
  private bridgeDeadDispose: (() => void) | null = null;
  private backendRebootDispose: (() => void) | null = null;
  /**
   * Count of externally-driven reboots (the weather-refresh flow, which
   * stops+reboots the emulator entirely in the main process) currently in
   * flight. The renderer's state machine isn't driving those reboots, so the
   * bridge-health monitor will briefly see the emulator vanish and come back.
   * While this is > 0 we suppress the crash / auto-relaunch path so it can't
   * (a) flip the canvas to "unresponsive" mid-refresh or (b) kick off a second,
   * colliding reboot. A COUNT (not a bool) so overlapping applies — e.g. two
   * quick clicks of Apply — stay suppressed until the LAST one settles.
   * Incremented by beginExternalReboot(), decremented by endExternalReboot().
   */
  private externalRebootDepth = 0;
  /** Consecutive auto-relaunches since the last sustained-healthy run (cap guard). */
  private autoRelaunchCount = 0;
  /** Timer that resets autoRelaunchCount once a run has stayed live long enough. */
  private autoRelaunchResetTimer: ReturnType<typeof setTimeout> | null = null;
  /** Latest boot-progress note (shown in the diag summary when diagnostics on). */
  private lastBootNote = "";
  /**
   * Persistent session log: boot steps + lifecycle markers (Live, crash reason,
   * auto-relaunch) + boot errors, each timestamped. Unlike the old `bootLog` it is
   * NEVER wiped on launch or crash — only on app close or an explicit Clear — so a
   * "loads then crashes" event can be read (and copied) after the fact. Boot ticks
   * for the same phase collapse onto one updating entry (see SessionLog). It records
   * across the whole app session regardless of the diagnostics flag, which only
   * controls visibility — so a crash is captured even before the panel is opened.
   */
  private readonly sessionLog = new SessionLog();
  /** rAF id for the FPS sampler; non-null only while diagnostics on + live. */
  private fpsRaf: number | null = null;
  /** Most recent measured fps (changed-frames-per-second). */
  private fps = 0;
  /** Per-second accumulator: changed-frame count + window-start timestamp. */
  private fpsChanged = 0;
  private fpsWindowStart = 0;
  /** Previous sampled-region signature, to detect canvas changes between frames. */
  private fpsPrevSig = -1;
  /** Tiny offscreen 2D context used to read a sample region of the noVNC canvas. */
  private fpsSampleCtx: CanvasRenderingContext2D | null = null;

  /** Live sunlight overlay (Issue 2): enabled flag, rAF id, and the offscreen
   * native-resolution scratch canvas reused each frame. The visible overlay
   * canvas lives inside #emu-screen and is (re)created on demand. */
  private liveSunlight = localStorage.getItem(LIVE_SUNLIGHT_KEY) === "true";
  private sunlightRaf: number | null = null;
  private sunlightScratch: HTMLCanvasElement | null = null;
  /** Raw pixels of the last drawn overlay frame (+ width); null forces the next redraw. */
  private sunlightPrev: Uint32Array | null = null;
  private sunlightPrevW = 0;
  private readonly onLiveSunlightChanged = (): void => {
    this.liveSunlight = localStorage.getItem(LIVE_SUNLIGHT_KEY) === "true";
    this.sunlightPrev = null; // settings changed: redraw even if the frame is static
    this.syncSunlightOverlay();
  };

  /** Issue 3: emulator app-log panel state. Default ON since v3.0.7 (#6): the
   * stream rides the input helper's shared pypkjs connection, so showing logs
   * no longer costs an extra bridge client. */
  private emuLogsEnabled = localStorage.getItem(EMU_LOGS_KEY) !== "false";
  private emuLogsExpanded = false;
  /** Lower-cased terms; a line shows when it contains any. Null = show everything. */
  private emuLogFilter: string[] | null = null;
  private readonly emuLogLines: string[] = [];
  private appLogDispose: (() => void) | null = null;
  /** Throttle for the collapsed-panel line-count summary (coalesces bursts). */
  private emuLogSummaryThrottle: ReturnType<typeof setTimeout> | null = null;
  /** Guards the one-shot history back-fill so overlapping syncEmuLogsPanel calls
   * can't inject the history twice. Reset when the line buffer is cleared (boot). */
  private emuLogsBackfilled = false;
  private readonly onEmuLogsChanged = (): void => {
    this.emuLogsEnabled = localStorage.getItem(EMU_LOGS_KEY) !== "false";
    // Tell main to start/stop the actual `pebble logs` stream. The stream only runs
    // while this is on, so the default (off) keeps the pypkjs bridge uncontended.
    void window.studio.setLogCapture(this.emuLogsEnabled);
    this.syncEmuLogsPanel();
  };

  /** Last time config received via setTimeBadge; null = hidden. */
  private timeCfg: TimeConfig | null = null;
  /** Interval id for the live-clock ticker in the time badge. */
  private badgeTimer: ReturnType<typeof setInterval> | null = null;
  /** Host timezone string last passed to setTimeBadge (used by the ticker). */
  private hostTz = "";

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "emu-panel";
    this.el.innerHTML = `
      <div class="emu-stage-wrap">
        <div class="emu-stage" id="emu-stage">
          <div class="emu-viewport">
            <div class="emu-frame-clip"></div>
            <div class="emu-screen-host">
              <div class="emu-screen" id="emu-screen"></div>
              <div class="emu-boot" role="status" hidden>
                <ol class="emu-boot__steps"></ol>
                <div class="emu-boot__bar"><div class="emu-boot__fill"></div></div>
              </div>
              <div class="emu-notice" role="alert" hidden>
                <span class="emu-notice__icon"></span>
                <span class="emu-notice__msg"></span>
                <span class="emu-notice__detail"></span>
                <span class="emu-notice__slot"></span>
              </div>
            </div>
            <div class="emu-hits"></div>
          </div>
        </div>
        <div class="emu-zoom" id="emu-zoom"></div>
      </div>
      <div class="emu-caption" id="emu-caption">
        <b class="emu-caption__name"></b>
        <span class="emu-caption__spec"></span>
        <span class="emu-phone-chip" role="status" hidden>Phone connected</span>
      </div>
      <div class="emu-finish" id="emu-finish" role="group" aria-label="Finish">
        <div class="emu-finish__swatches"></div>
        <span class="emu-finish__name"></span>
      </div>
      <div class="emu-toolbar emu-actions" id="emu-actions" role="toolbar" aria-label="Emulator">
        <div class="emu-action-group">
          <button class="emu-action" id="emu-tap" type="button">Tap</button>
          <button class="emu-action" id="emu-shake" type="button">Shake</button>
          <button class="emu-action" id="emu-timeline" type="button" aria-pressed="false">Timeline</button>
          <button class="emu-action" id="emu-backlight" type="button">Backlight</button>
        </div>
        <div class="emu-action-group">
          <span class="emu-relaunch-slot"></span>
          <button class="emu-action" id="emu-force-close" type="button">Stop</button>
        </div>
      </div>
      <div class="emu-status-row">
        <span class="emu-status" id="emu-status"></span>
      </div>
      <div class="emu-diag" id="emu-diag" hidden>
        <button class="emu-diag-header" id="emu-diag-toggle" type="button" aria-expanded="false" title="Show/hide the diagnostics session log">
          <span class="emu-diag-caret" aria-hidden="true"></span>
          <span class="emu-diag-summary" id="emu-diag-summary">Diagnostics</span>
        </button>
        <div class="emu-diag-body" id="emu-diag-body" hidden>
          <pre class="emu-diag-log" id="emu-diag-log"></pre>
          <div class="emu-diag-actions">
            <button class="ui-btn ui-btn--quiet emu-diag-btn" id="emu-diag-copy" type="button">Copy log</button>
            <button class="ui-btn ui-btn--quiet emu-diag-btn" id="emu-diag-clear" type="button">Clear</button>
          </div>
        </div>
      </div>
      <div class="emu-diag emu-logs" id="emu-logs" hidden>
        <button class="emu-diag-header" id="emu-logs-toggle" type="button" aria-expanded="false" title="Show/hide the emulator app logs (pebble logs)">
          <span class="emu-diag-caret" aria-hidden="true"></span>
          <span class="emu-diag-summary" id="emu-logs-summary">Emulator logs</span>
        </button>
        <div class="emu-diag-body" id="emu-logs-body" hidden>
          <pre class="emu-diag-log" id="emu-logs-log"></pre>
          <div class="emu-diag-actions">
            <button class="ui-btn ui-btn--quiet emu-diag-btn" id="emu-logs-copy" type="button">Copy log</button>
            <button class="ui-btn ui-btn--quiet emu-diag-btn" id="emu-logs-clear-filter" type="button" hidden>Clear filter</button>
          </div>
        </div>
      </div>
    `;

    this.screenHost = this.el.querySelector<HTMLElement>("#emu-screen")!;
    this.screenFrame = this.el.querySelector<HTMLElement>(".emu-screen-host")!;
    this.screenFrame.addEventListener("animationend", (e) => {
      const name = (e as AnimationEvent).animationName;
      if (!name || name === REVEAL_ANIMATION) this.screenFrame.classList.remove(REVEAL_CLASS);
    });
    this.status = this.el.querySelector<HTMLElement>("#emu-status")!;
    this.bootEl = this.el.querySelector<HTMLElement>(".emu-boot")!;
    this.bootFill = this.el.querySelector<HTMLElement>(".emu-boot__fill")!;
    this.noticeEl = this.el.querySelector<HTMLElement>(".emu-notice")!;
    this.noticeMsg = this.el.querySelector<HTMLElement>(".emu-notice__msg")!;
    this.noticeDetail = this.el.querySelector<HTMLElement>(".emu-notice__detail")!;
    this.el.querySelector<HTMLElement>(".emu-notice__icon")!.append(icon("warn", { size: 18 }));
    const noticeBtn = button({
      label: "Relaunch", variant: "primary", icon: "reinstall",
      onClick: () => (this.state === "unresponsive" ? this.relaunch() : this.launch()),
    });
    this.el.querySelector(".emu-notice__slot")!.replaceWith(noticeBtn.el);
    this.buildBootRows();
    // Non-system-time badge: lives right after the ● Live status in the zoom-row.
    // Styled by .emu-time-badge (added in a later task); functional/unstyled now.
    const badge = document.createElement("span");
    badge.className = "emu-time-badge";
    badge.hidden = true;
    this.timeBadge = badge;
    this.status.insertAdjacentElement("afterend", badge);
    this.caption = this.el.querySelector<HTMLElement>("#emu-caption")!;
    this.captionName = this.caption.querySelector<HTMLElement>(".emu-caption__name")!;
    this.captionSpec = this.caption.querySelector<HTMLElement>(".emu-caption__spec")!;
    this.statusUi = statusDot("stopped");
    this.captionName.insertAdjacentElement("afterend", this.statusUi.el);
    this.finishSwatches = this.el.querySelector<HTMLElement>(".emu-finish__swatches")!;
    this.finishName = this.el.querySelector<HTMLElement>(".emu-finish__name")!;
    window.addEventListener(FINISH_EVENT, (e) => {
      const d = (e as CustomEvent<{ platform: PlatformId; key: string }>).detail;
      if (d && d.platform === this.finishRowFor) this.syncFinishRow(d.key);
    });

    // Toolbar: an icon on each action; Relaunch is the primary ui button.
    const toolIcons: [string, IconName][] = [
      ["#emu-tap", "tap"], ["#emu-shake", "shake"], ["#emu-timeline", "timeline"],
      ["#emu-backlight", "light"], ["#emu-force-close", "stop"],
    ];
    for (const [sel, name] of toolIcons) {
      this.el.querySelector<HTMLButtonElement>(sel)!.prepend(icon(name, { size: 16 }));
    }
    this.relaunchUi = button({ label: "Launch", variant: "primary", icon: "play" });
    this.relaunchBtn = this.relaunchUi.el;
    this.relaunchBtn.id = "emu-relaunch";
    this.relaunchBtn.classList.add("emu-relaunch");
    this.el.querySelector(".emu-relaunch-slot")!.replaceWith(this.relaunchBtn);
    this.relaunchTipDispose = attachTooltip(this.relaunchBtn, "Boot the watch");
    this.forceCloseBtn = this.el.querySelector<HTMLButtonElement>("#emu-force-close")!;
    attachTooltip(this.el.querySelector<HTMLElement>("#emu-timeline")!, "Timeline quick view");
    attachTooltip(this.el.querySelector<HTMLElement>("#emu-backlight")!, "Keep the screen lit (shakes the watch every second; change in Capture)");
    attachTooltip(this.forceCloseBtn, "Stop the emulator");
    this.stage = this.el.querySelector<HTMLElement>("#emu-stage")!;
    this.viewport = this.el.querySelector<HTMLElement>(".emu-viewport")!;
    this.frameClip = this.el.querySelector<HTMLElement>(".emu-frame-clip")!;
    this.hits = this.el.querySelector<HTMLElement>(".emu-hits")!;
    // The old round-only black/white bezel choice becomes a finish, once, before any
    // finish is loaded.
    migrateBezel();
    this.diagEl = this.el.querySelector<HTMLElement>("#emu-diag")!;
    this.diagSummary = this.el.querySelector<HTMLElement>("#emu-diag-summary")!;
    this.diagBody = this.el.querySelector<HTMLElement>("#emu-diag-body")!;
    this.diagLog = this.el.querySelector<HTMLElement>("#emu-diag-log")!;
    // Both disclosure carets are the chev icon; CSS rotates it 180 degrees when open.
    for (const c of this.el.querySelectorAll(".emu-diag-caret")) c.append(icon("chev", { size: 14 }));
    this.diagToggle = this.el.querySelector<HTMLButtonElement>("#emu-diag-toggle")!;
    this.diagCopyBtn = this.el.querySelector<HTMLButtonElement>("#emu-diag-copy")!;
    this.diagToggle.addEventListener("click", () => this.setDiagExpanded(!this.diagExpanded));
    this.diagCopyBtn.addEventListener("click", () => void this.copySessionLog());
    this.el.querySelector<HTMLButtonElement>("#emu-diag-clear")!
      .addEventListener("click", () => {
        this.sessionLog.clear();
        this.renderDiag();
      });

    const logsToggle = this.el.querySelector<HTMLButtonElement>("#emu-logs-toggle")!;
    const logsCopy = this.el.querySelector<HTMLButtonElement>("#emu-logs-copy")!;
    logsToggle.addEventListener("click", () => this.setEmuLogsExpanded(!this.emuLogsExpanded));
    logsCopy.addEventListener("click", () => void this.copyEmuLog());
    this.el.querySelector<HTMLButtonElement>("#emu-logs-clear-filter")!
      .addEventListener("click", () => this.setLogFilter(null));
    window.addEventListener(EMU_LOGS_EVENT, this.onEmuLogsChanged);
    // Real phone (v3.5.0): the header chip shows only while a phone is connected.
    const phoneChip = this.caption.querySelector<HTMLElement>(".emu-phone-chip")!;
    const paintPhone = (st: PhoneLinkStatus | null | undefined): void => { phoneChip.hidden = st?.state !== "connected"; };
    window.studio.onPhoneStatus?.(paintPhone);
    void window.studio.phoneStatus?.().then(paintPhone).catch(() => {});

    // Always subscribe to live lines (cheap); the panel visibility is separate.
    this.appLogDispose = window.studio.onAppLog((line) => {
      this.emuLogLines.push(line);
      const overflow = this.emuLogLines.length - EMU_LOGS_CAP;
      if (overflow > 0) this.emuLogLines.splice(0, overflow);
      if (this.emuLogsEnabled && this.emuLogsExpanded) this.renderEmuLog();
      // Keep the collapsed header's "· N lines" count live as lines stream in —
      // it's the "is anything happening?" affordance. Throttled so a burst of
      // lines doesn't thrash layout (renderEmuLog already refreshes it when open).
      else if (this.emuLogsEnabled) this.scheduleEmuLogSummary();
    });
    // Push the persisted toggle state to main so the stream's on/off matches the UI
    // from the first boot (main defaults to off until told otherwise).
    void window.studio.setLogCapture(this.emuLogsEnabled);
    this.syncEmuLogsPanel();

    // Create the four hit buttons ONCE. They persist across model switches and
    // move into each new frame layer.
    this.createButtons();

    // Tap / Shake — no-op unless the emulator is live (don't fire IPC at a dead one).
    const tapBtn = this.el.querySelector<HTMLButtonElement>("#emu-tap")!;
    const shakeBtn = this.el.querySelector<HTMLButtonElement>("#emu-shake")!;
    this.tapBtn = tapBtn;
    this.shakeBtn = shakeBtn;
    this.timelineBtn = this.el.querySelector<HTMLButtonElement>("#emu-timeline")!;
    tapBtn.addEventListener("click", () => {
      if (this.state !== "live") return;
      void window.studio.accelTap();
    });
    shakeBtn.addEventListener("click", () => {
      if (this.state !== "live") return;
      void window.studio.accelTap();
      // Re-check live before the delayed second tap: the emulator may have stopped
      // within 120ms, and firing IPC at a dead backend is a no-op at best.
      setTimeout(() => { if (this.state === "live") void window.studio.accelTap(); }, 120);
    });
    this.timelineBtn.addEventListener("click", () => {
      if (this.state !== "live") return;
      const next = !this.timelinePeek;
      // Optimistic toggle for instant feedback; confirm or revert on the result.
      this.timelinePeek = next;
      this.timelineBtn.setAttribute("aria-pressed", String(next));
      window.studio.timelineQuickView(next)
        .then(() => {
          // Guard the async status write: a Relaunch/Force-close between the click
          // and this resolution must keep its "Stopping…"/"Stopped" — don't clobber.
          if (this.state !== "live") return;
          this.status.textContent = next ? "Timeline peek on — sample pin added" : "Timeline peek off";
        })
        .catch((e: unknown) => {
          // Roll back the optimistic toggle and surface why — but only while still
          // live, so a lifecycle status (Stopping…/Stopped) isn't overwritten.
          this.timelinePeek = !next;
          this.timelineBtn.setAttribute("aria-pressed", String(!next));
          if (this.state !== "live") return;
          this.status.textContent = `Timeline peek failed: ${e instanceof Error ? e.message : String(e)}`;
        });
    });
    // Backlight: the always-on keepalive toggle (emu:backlightAlways; the method,
    // Back-press or Motion, is chosen in Settings). A saved preference, so it works
    // whether or not the watch is running; main applies it while one is.
    this.backlightBtn = this.el.querySelector<HTMLButtonElement>("#emu-backlight")!;
    const paintBacklight = (on: boolean): void => this.backlightBtn.setAttribute("aria-pressed", String(on));
    paintBacklight(loadBacklightAlways());
    this.backlightBtn.addEventListener("click", () => {
      setBacklightAlways(this.backlightBtn.getAttribute("aria-pressed") !== "true", (on) => window.studio.backlightAlways(on));
    });
    window.addEventListener(BACKLIGHT_ALWAYS_EVENT, (e) => {
      paintBacklight(Boolean((e as CustomEvent<{ on: boolean }>).detail?.on));
    });

    // Group dividers: each logical group wraps as a unit (CSS), and the row
    // centers when it wraps. The 1px divider between groups is drawn as a
    // zero-layout ::before on each follower group, so toggling it never changes
    // wrapping (no oscillation). syncActionDividers() decides which groups are
    // row-followers and shows their divider; an always-on ResizeObserver re-runs
    // it as the window/row width changes.
    this.actionsRow = this.el.querySelector<HTMLElement>("#emu-actions")!;
    this.actionGroups = Array.from(this.actionsRow.querySelectorAll<HTMLElement>(".emu-action-group"));
    this.actionsObserver = new ResizeObserver(() => this.syncActionDividers());
    this.actionsObserver.observe(this.actionsRow);
    this.syncActionDividers();

    // Lifecycle buttons. The single Launch/Relaunch button routes to relaunch()
    // when live and launch() otherwise.
    this.relaunchBtn.addEventListener("click", () => {
      if (this.state === "live" || this.state === "unresponsive") void this.relaunch();
      else void this.launch();
    });
    this.forceCloseBtn.addEventListener("click", () => void this.forceClose());

    // Zoom: one segmented control in the stage's top-right, built once.
    this.zoomSeg = segmented<ZoomLevel>({
      label: "Zoom",
      options: [
        { value: "1", label: "1×" }, { value: "1.5", label: "1.5×" }, { value: "2", label: "2×" },
        { value: "3", label: "3×" }, { value: "fit", label: "Fit" },
      ],
      value: this.normalizeZoom(localStorage.getItem(ZOOM_KEY)),
      onChange: (z) => this.applyZoom(z),
    });
    this.el.querySelector("#emu-zoom")!.append(this.zoomSeg.el);

    // Re-lay the frame out whenever the stage resizes (centring at every zoom, and
    // re-fitting under Fit).
    this.stageObserver = new ResizeObserver(() => this.layoutFrame());
    this.stageObserver.observe(this.stage);
    // The strap-fade mask follows the visible stage area while it scrolls.
    this.stage.addEventListener("scroll", () => this.syncFadeMask());

    // Restore saved zoom
    const savedZoom = this.normalizeZoom(localStorage.getItem(ZOOM_KEY));
    this.applyZoom(savedZoom);

    // I-runtime: keyboard shortcuts (only fire when live). Bound to window so a
    // press anywhere drives the emulator; re-read bindings on the change event.
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("pebble-studio:keybindings-changed", this.onBindingsChanged);

    // J-runtime: diagnostics overlay. Restore the persisted flag; re-read on the
    // change event so the Settings toggle (Wave 2b) reflects live.
    window.addEventListener("pebble-studio:diagnostics-changed", this.onDiagnosticsChanged);
    // Issue 2: live sunlight overlay. Re-read the setting and restart/stop the
    // overlay loop whenever the toggle in Settings changes.
    window.addEventListener(LIVE_SUNLIGHT_EVENT, this.onLiveSunlightChanged);
    // Record boot-progress into the persistent session log for the WHOLE app
    // session — NOT just while diagnostics is visible — so a "loads then crashes"
    // event is captured even if the panel was never opened. The diagnostics flag
    // only controls visibility (and the costly FPS sampler) below.
    this.bootProgressDispose = studioBootProgress().onBootProgress((msg) => {
      this.lastBootNote = msg;
      this.advanceBoot(msg);
      this.sessionLog.appendBootStep(msg);
      if (this.diagnostics) this.renderDiag();
    });
    this.setDiagnostics(localStorage.getItem(DIAGNOSTICS_KEY) === "on");

    // H4: subscribe to bridge-dead notifications from the main-process health
    // monitor. Only transition when live — ignore if already stopping/booting.
    // C4: install bridge recovery stops and restarts the whole stack in main. Hold
    // off bridge-dead while it runs, then reconnect the screen to the new stack
    // (websockify went away with the old one). A failed restart only re-arms
    // bridge-dead; main reports the failure through it.
    this.backendRebootDispose = studioBootProgress().onBackendReboot?.((ev) => {
      if (ev.phase === "begin") { this.beginExternalReboot(); return; }
      const mine = ev.ok === true && ev.platform === this.currentPlatform;
      void (mine ? this.reconnectAfterClear(ev.platform as PlatformId) : Promise.resolve())
        .catch((err) => console.warn("[emu] reconnect after reboot failed:", err))
        .finally(() => this.endExternalReboot());
    }) ?? null;
    this.bridgeDeadDispose = studioBootProgress().onBridgeDead((reason) => {
      // An external reboot (weather refresh) is tearing the emulator down and
      // back up in the main process; the monitor naturally sees it disappear.
      // Ignore — that flow owns the lifecycle and reconnects when it's done.
      if (this.externalRebootDepth > 0) return;
      if (this.state !== "live") return;
      // A run just ended — cancel the pending "recovered" reset so a crash
      // before the healthy window elapses still counts toward the cap.
      this.clearAutoRelaunchResetTimer();
      // Record the crash in the persistent session log (this is the event that was
      // invisible before — the watch "loaded then crashed" and the log was empty).
      this.logEvent("crash", `Emulator stopped responding (reason: ${reason})`);

      const autoEnabled = localStorage.getItem(AUTO_RELAUNCH_KEY) === "true";
      if (autoEnabled && this.autoRelaunchCount < AUTO_RELAUNCH_CAP) {
        this.autoRelaunchCount++;
        this.logEvent("relaunch", `Auto-relaunch (${this.autoRelaunchCount}/${AUTO_RELAUNCH_CAP})`);
        console.warn(
          "[emu] bridge-dead (reason:", reason, ") — auto-relaunching",
          `(${this.autoRelaunchCount}/${AUTO_RELAUNCH_CAP})`,
        );
        this.disconnectVnc();
        this.status.textContent = `Emulator crashed, reconnecting (${this.autoRelaunchCount}/${AUTO_RELAUNCH_CAP})`;
        this.status.classList.remove("emu-status--live");
        this.status.classList.add("emu-status--dead");
        // relaunch() runs from "unresponsive"; it stops + reboots + reinstalls.
        this.state = "unresponsive";
        this.updateLifecycleButtons();
        void this.relaunch({ auto: true });
        return;
      }

      // Auto-relaunch off, or the cap is exhausted → surface the manual recovery.
      console.warn(
        "[emu] bridge-dead (reason:", reason, ") — entering unresponsive",
        autoEnabled ? "(auto-relaunch cap reached)" : "(auto-relaunch off)",
      );
      this.state = "unresponsive";
      this.disconnectVnc();
      this.status.textContent = autoEnabled
        ? "Emulator keeps crashing"
        : "Emulator stopped responding";
      this.status.classList.remove("emu-status--live");
      this.status.classList.add("emu-status--dead");
      this.updateLifecycleButtons();
    });

    // Start disabled until something is running
    this.updateLifecycleButtons();
  }

  /**
   * I-runtime: map a key press to an emulator action and fire it — only when the
   * emulator is `live`. Ignores keys typed into form controls/contentEditable and
   * any chord with a modifier (ctrl/alt/meta) so app shortcuts aren't hijacked.
   */
  private handleKeyDown(e: KeyboardEvent): void {
    if (this.state !== "live") return;
    // A modal (e.g. the What's New / changelog dialog) owns the keyboard while
    // open — don't let a key press leak through and drive the watch behind it.
    if (document.querySelector(".cl-overlay")) return;
    // Any modifier chord (incl. Shift) belongs to app shortcuts, not the emulator —
    // Shift+ArrowUp must not drive the watch's Up button.
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    const t = e.target as HTMLElement | null;
    if (t) {
      const tag = t.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || t.isContentEditable) return;
    }
    const action = resolveAction(e.key, this.bindings);
    if (!action) return;
    e.preventDefault();
    switch (action) {
      case "back":
      case "up":
      case "select":
      case "down":
        this.flashButton(action);
        void window.studio.button(action);
        break;
      case "tap":
        void window.studio.accelTap();
        break;
      case "shake":
        // Mirror the Shake button: a double-tap. Re-check live before the delayed
        // second tap so it doesn't fire IPC at an emulator stopped within 120ms.
        void window.studio.accelTap();
        setTimeout(() => { if (this.state === "live") void window.studio.accelTap(); }, 120);
        break;
      case "light":
        void window.studio.backlightPulse();
        break;
      case "screenshot":
        // Drive the Capture bar via a window event so the shortcut works even when
        // the Capture pane isn't the visible inspector. (Event name mirrored in
        // CaptureBar.) Only reached when live (guarded above).
        window.dispatchEvent(new Event("pebble-studio:capture-screenshot"));
        break;
      case "record":
        window.dispatchEvent(new Event("pebble-studio:capture-record"));
        break;
    }
  }

  /** Per-button flash timers, so a held key (keydown auto-repeat) keeps the
   * button pressed instead of flickering — each repeat re-arms the same timer. */
  private readonly flashTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Press feedback for a keyboard-driven press: the same shift + glow a pointer
   * press gets. Auto-repeat keeps it held without restarting the glow. */
  private flashButton(id: ButtonId): void {
    const el = this.buttonEls.find((b) => b.dataset.button === id);
    if (!el) return;
    const prev = this.flashTimers.get(id);
    if (prev) clearTimeout(prev);
    else this.pressFeedback(el, true);
    this.flashTimers.set(id, setTimeout(() => {
      this.pressFeedback(el, false);
      this.flashTimers.delete(id);
    }, 140));
  }

  /** Press (down) or release (up) feedback on a hit button: `is-pressed` shifts it
   * 3 px toward the screen (CSS); on press the accent glow flashes 0.85 → 0 over
   * 420 ms (WAAPI; skipped under reduced motion, where CSS holds the glow instead). */
  private pressFeedback(el: HTMLButtonElement, down: boolean): void {
    el.classList.toggle("is-pressed", down);
    // The drawn button (its <g data-btn> in the frame SVG) moves 3 px into the case
    // too, in frame units (CSS px in the SVG's user space = 3 / scale).
    const id = el.dataset.button as ButtonId;
    const g = this.layer?.querySelector<SVGGElement>(`[data-btn="${id}"]`);
    if (g && this.layerPlatform && this.layerModel) {
      const [dx, dy] = pressShift(this.layerPlatform, this.layerModel, id);
      g.style.transform = down ? `translate(${px(dx / this.scale)}, ${px(dy / this.scale)})` : "";
    }
    if (!down) return;
    const glow = el.querySelector<HTMLElement>(".emu-hit__glow");
    if (glow && typeof glow.animate === "function" && !reducedMotion()) {
      glow.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 420, easing: "ease-out" });
    }
  }

  /** Coerce a stored zoom string to a valid ZoomLevel, defaulting to "1". */
  private normalizeZoom(raw: string | null): ZoomLevel {
    return raw === "1.5" || raw === "2" || raw === "3" || raw === "fit" ? raw : "1";
  }

  /** Apply a zoom level to the frame and persist the choice. */
  private applyZoom(z: ZoomLevel): void {
    this.zoom = z;
    // Reflect + persist the selection (incl. "fit").
    if (this.zoomSeg.value !== z) this.zoomSeg.set(z);
    localStorage.setItem(ZOOM_KEY, z);
    this.layoutFrame();
  }

  /** The stage's inner size (the box the case is centred and fitted in). */
  private stageSize(): { w: number; h: number } {
    return { w: this.stage.clientWidth, h: this.stage.clientHeight };
  }

  /**
   * Size and place the mounted frame layer, the screen host and the hit buttons
   * for the current zoom and stage size (spec §4). 1×–3× put that many CSS px on
   * each emulator px; Fit fits the case plus a 25% strap stub above and below
   * (fitCaseScale) with a 24 px margin and
   * keeps the last scale when the stage can't be measured yet. The screen host is
   * exactly screen × scale, so noVNC's scaleViewport + per-axis pointer mapping
   * see a container of the logical screen size times the scale.
   */
  private layoutFrame(): void {
    const m = this.layerModel, layer = this.layer;
    if (!m || !layer) return;
    const stage = this.stageSize();
    if (this.zoom === "fit") {
      const s = fitCaseScale(m, stage);
      if (s > 0) this.scale = s;
    } else {
      this.scale = parseFloat(this.zoom);
    }
    const scale = this.scale;
    const L = frameLayout(m, scale, stage);
    place(layer, L.layer);
    place(this.hits, L.layer);
    place(this.screenFrame, L.screen);
    this.screenFrame.style.borderRadius = m.round ? "50%" : "";
    // The model-switch crossfade scales both about the case centre.
    const cx = (m.caseBox.x - m.vb.x + m.caseBox.w / 2) * scale;
    const cy = (m.caseBox.y - m.vb.y + m.caseBox.h / 2) * scale;
    layer.style.transformOrigin = `${px(cx)} ${px(cy)}`;
    this.hits.style.transformOrigin = layer.style.transformOrigin;
    this.screenFrame.style.transformOrigin = `${px(L.layer.left + cx - L.screen.left)} ${px(L.layer.top + cy - L.screen.top)}`;

    for (const el of this.buttonEls) {
      const id = el.dataset.button as ButtonId;
      const b = m.buttons[id];
      place(el, { left: (b.x - m.vb.x) * scale, top: (b.y - m.vb.y) * scale, w: b.w * scale, h: b.h * scale });
      // Invisible ::before extension so the hit area is at least 24 x 24 px. It grows
      // outward, away from the screen (along the outward radial on round pushers),
      // and is centred on the other axis for square buttons.
      const [ox, oy] = outward(this.layerPlatform!, m, id);
      const needW = Math.max(0, MIN_HIT_PX - b.w * scale);
      const needH = Math.max(0, MIN_HIT_PX - b.h * scale);
      el.style.setProperty("--hit-l", px(needW * (1 - ox) / 2));
      el.style.setProperty("--hit-r", px(needW * (1 + ox) / 2));
      el.style.setProperty("--hit-t", px(needH * (1 - oy) / 2));
      el.style.setProperty("--hit-b", px(needH * (1 + oy) / 2));
      const glow = el.querySelector<HTMLElement>(".emu-hit__glow")!;
      const pusher = this.layerPlatform ? pusherRect(this.layerPlatform, id) : null;
      if (pusher) {
        // Round pushers are rotated rects: the glow is the rect itself, centred in
        // its bounding box and turned to the pusher's clock angle.
        Object.assign(glow.style, {
          inset: "auto", left: "50%", top: "50%",
          width: px(pusher.w * scale), height: px(pusher.h * scale),
          borderRadius: px(pusher.rx * scale),
          transform: `translate(-50%, -50%) rotate(${pusher.clockDeg}deg)`,
        });
      } else {
        Object.assign(glow.style, { inset: "", left: "", top: "", width: "", height: "", transform: "", borderRadius: px(3 * scale) });
      }
    }

    // Scroll extent: the case plus its 24 px margin (the straps beyond it are
    // clipped by the viewport, so they never extend the scroll range).
    const EDGE = 24;
    const caseRight = L.layer.left + (m.caseBox.x - m.vb.x + m.caseBox.w) * scale + EDGE;
    const caseBottom = L.layer.top + (m.caseBox.y - m.vb.y + m.caseBox.h) * scale + EDGE;
    this.viewport.style.width = px(Math.max(stage.w, caseRight));
    this.viewport.style.height = px(Math.max(stage.h, caseBottom));
    const fits = m.caseBox.w * scale + 2 * EDGE <= stage.w && m.caseBox.h * scale + 2 * EDGE <= stage.h;
    const scrolls = this.zoom !== "fit" && !fits;
    this.stage.classList.toggle("emu-stage--scroll", scrolls);

    // When a new scale or model makes the stage scroll, open it with the screen
    // centre at the stage centre (clamped), not at the top-left corner.
    const key = `${this.layerPlatform}@${scale}`;
    if (scrolls && key !== this.scrollCentredFor) {
      const sx = L.screen.left + L.screen.w / 2 - this.stage.clientWidth / 2;
      const sy = L.screen.top + L.screen.h / 2 - this.stage.clientHeight / 2;
      this.stage.scrollLeft = clamp(sx, 0, Math.max(0, this.stage.scrollWidth - this.stage.clientWidth));
      this.stage.scrollTop = clamp(sy, 0, Math.max(0, this.stage.scrollHeight - this.stage.clientHeight));
    }
    this.scrollCentredFor = scrolls ? key : "";
    this.syncFadeMask();
  }

  /** Keep the strap-fade mask on the visible stage area: the frame clip spans the whole
   * scroll content, so its mask is one stage tall, placed at the current scroll offset. */
  private syncFadeMask(): void {
    const c = this.frameClip.style;
    c.setProperty("--fade-h", px(this.stage.clientHeight));
    c.setProperty("--fade-y", px(this.stage.scrollTop));
  }

  /**
   * Show `p`'s frame. The first mount (and every swap under reduced motion) is
   * instant. Otherwise the old layer slides out (200 ms, 40 px, to 0.94 and
   * transparent), then the new one is built and slides in from the other side
   * (360 ms, with a 1.02 overshoot at 70 %); see switchMotion.ts. A later model in
   * the picker slides left, an earlier one right. Purely visual: VNC teardown and
   * boot never wait on it. A switch that arrives mid-slide-out just retargets the
   * layer built after it (its in-slide direction is from the old layer's model).
   * A model switch starts this at the pick (see show()), so the slide runs while the
   * old watch stops. While the old layer slides out it holds only the old watch: the
   * new watch's caption, boot steps and waking sweep wait for its layer (layerIn).
   */
  private showFrame(p: PlatformId): void {
    // Relaunching the same watch keeps its frame (no crossfade for a non-switch).
    if (p === this.framePlatform && p === this.layerPlatform && !this.swapping) return;
    this.framePlatform = p;
    const old = this.layer;
    if (!old || reducedMotion() || typeof old.animate !== "function") {
      this.mountLayer(p);
      this.layerIn(p);
      return;
    }
    if (this.swapping) return;
    this.swapping = true;
    const from = this.layerPlatform ?? p;
    const { out, outOpts } = switchKeyframes(switchDirection(from, p, PICKER_ORDER));
    const anims = [old.animate(out, outOpts), this.screenFrame.animate(out, outOpts), this.hits.animate(out, outOpts)];
    const next = (): void => {
      for (const a of anims) a.cancel();
      this.swapping = false;
      const target = this.framePlatform;
      if (!target) return;
      this.mountLayer(target);
      const { in: inn, inOpts } = switchKeyframes(switchDirection(from, target, PICKER_ORDER));
      this.layer?.animate(inn, inOpts);
      this.screenFrame.animate(inn, inOpts);
      this.hits.animate(inn, inOpts);
      this.layerIn(target);
    };
    void anims[0].finished.then(next, next);
  }

  /**
   * `p`'s layer is mounted: it owns the screen now. Drop the old watch's pixels if its
   * stop is still running (a switch slides before the stop ends), then show what the
   * slide-out held back: the caption, the boot steps and the waking sweep.
   */
  private layerIn(p: PlatformId): void {
    if (this.vnc && this.currentPlatform !== p) this.disconnectVnc();
    this.paintCaption();
    this.syncBootOverlay();
    this.setWaking(this.wakingWanted);
  }

  /** Name the mounted watch in the caption; blank while a layer slides out. */
  private paintCaption(): void {
    const m = this.swapping || !this.layerPlatform ? null : frameModel(this.layerPlatform);
    this.captionName.textContent = m?.name ?? "";
    this.captionSpec.textContent = m?.spec ?? "";
  }

  /** Replace the mounted layer with a fresh one for `p` (its saved finish), set the hit
   * buttons' press vectors and lay it all out. The screen host is only repositioned. */
  private mountLayer(p: PlatformId): void {
    const m = frameModel(p);
    const layer = document.createElement("div");
    layer.className = "emu-layer";
    const svgHost = document.createElement("div");
    svgHost.className = "emu-layer__svg";
    layer.appendChild(svgHost);
    for (const el of this.buttonEls) {
      const id = el.dataset.button as ButtonId;
      const [dx, dy] = pressShift(p, m, id);
      el.style.setProperty("--press-x", px(dx));
      el.style.setProperty("--press-y", px(dy));
    }
    this.layer?.remove();
    this.frameClip.appendChild(layer);
    this.layer = layer;
    this.layerModel = m;
    this.layerPlatform = p;
    this.finishKey = loadFinish(p);
    this.renderFinish();
    this.layoutFrame();
  }

  /** Draw the mounted layer's SVG with the current finish. frameSvg output is
   * trusted static markup built only from constants (no user input). */
  private renderFinish(): void {
    if (!this.layer || !this.layerPlatform) return;
    const svgHost = this.layer.querySelector<HTMLElement>(".emu-layer__svg")!;
    svgHost.innerHTML = frameSvg(this.layerPlatform, this.finishKey, { idPrefix: "emu-frame" });
  }

  /** The finish of the current watch ("" before the first model). Mid-switch this is the
   * incoming model's saved finish, not the one still drawn on the outgoing layer. */
  get finish(): string {
    const p = this.framePlatform;
    if (!p) return "";
    return p === this.layerPlatform ? this.finishKey : loadFinish(p);
  }

  /**
   * Switch the current watch's finish: re-render the frame SVG only (the screen
   * host and VNC are untouched), persist it per platform, and announce it with
   * `pebble-studio:finish-changed` ({ platform, key }) on window.
   */
  setFinish(key: string): void {
    // The target model: mid-switch the outgoing layer is left alone, and the incoming
    // one loads the saved finish when it mounts.
    const p = this.framePlatform;
    if (!p) return;
    const f = resolveFinish(p, key);
    saveFinish(p, f.key);
    if (p === this.layerPlatform) {
      this.finishKey = f.key;
      this.renderFinish();
    }
    window.dispatchEvent(new CustomEvent(FINISH_EVENT, { detail: { platform: p, key: f.key } }));
  }

  /**
   * Recompute which action groups draw their leading divider. A divider is only
   * wanted between two groups on the SAME row, so we read each group's offsetTop
   * and let actionDividerFlags() (pure, tested) decide; a group that has wrapped
   * to a new row drops its divider. Dividers are zero-layout ::before elements,
   * so toggling `has-divider` never re-triggers wrapping.
   */
  private syncActionDividers(): void {
    const flags = actionDividerFlags(this.actionGroups.map((g) => g.offsetTop));
    this.actionGroups.forEach((g, i) => g.classList.toggle("has-divider", flags[i]));
  }

  /**
   * Reflect the lifecycle state on the buttons:
   *  - Launch/Relaunch: label is "Relaunch" when live, "Launch" otherwise;
   *    enabled iff (stopped && a platform is selected) || live — disabled while
   *    booting/stopping so it can't be spammed.
   *  - Force-close: enabled while booting or live (something to cancel).
   *  - Tap/Shake + the four nubs: disabled unless live (no IPC at a dead emu).
   */
  private updateLifecycleButtons(): void {
    const s = this.state;
    const queued = this.pendingLaunch !== null;
    // "Relaunch" label for live or unresponsive; "Launching…" while a launch waits
    // for the old watch to stop; "Launch" otherwise.
    const label = queued ? "Launching…" : (s === "live" || s === "unresponsive") ? "Relaunch" : "Launch";
    if (this.relaunchBtn.textContent !== label) {
      this.relaunchUi.setState("rest", label);
      this.relaunchTipDispose?.();
      this.relaunchTipDispose = attachTooltip(
        this.relaunchBtn,
        label === "Relaunch" ? "Stop and boot the watch again"
          : queued ? "Boots as soon as the old watch has stopped" : "Boot the watch",
      );
    }
    // Caption status: a flat dot plus a word.
    this.statusUi.set(
      s === "live" ? "running"
        : s === "booting" ? "starting"
          : s === "unresponsive" || (s === "stopped" && this.launchFailed) ? "error"
            : "stopped",
    );
    this.syncBootOverlay();
    // The waking sweep only runs while a watch is coming up (booting, or live before
    // its first frame); a failed or stopped boot ends it.
    if (s !== "booting" && s !== "live") this.setWaking(false);
    // Launch can also be clicked while a stop is in flight: it is queued (see launch()).
    const canQueue = this.stopsInFlight > 0 && !queued && !!this.launchTarget();
    this.relaunchBtn.disabled = this.sdkChangeDepth > 0
      || !((s === "stopped" && this.currentPlatform) || s === "live" || s === "unresponsive" || canQueue);
    // Force-close enabled while booting, live, or unresponsive (something to kill),
    // and while a launch is queued (Stop cancels it).
    this.forceCloseBtn.disabled = !(s === "booting" || s === "live" || s === "unresponsive" || queued);

    // Attention ring on Relaunch when the watch stopped responding or the last launch failed.
    if (s === "unresponsive" || (s === "stopped" && this.launchFailed)) {
      this.relaunchBtn.classList.add("emu-action--attn");
    } else {
      this.relaunchBtn.classList.remove("emu-action--attn");
    }

    const liveActions = s === "live";
    this.tapBtn.disabled = !liveActions;
    this.shakeBtn.disabled = !liveActions;
    this.timelineBtn.disabled = !liveActions;
    for (const el of this.buttonEls) el.disabled = !liveActions;

    // J-runtime: the FPS sampler only runs while diagnostics on AND live.
    this.syncFpsSampler();
    // Issue 2: the live sunlight overlay only runs while the setting is on AND live.
    this.syncSunlightOverlay();
  }

  /** Tell the stepper how many apps its last step will install (label only). */
  setInstallCount(n: number): void {
    this.installCount = n;
    this.buildBootRows();
  }

  /** Build the four step rows (label, icon slot, time) and paint them for the current step. */
  private buildBootRows(): void {
    const list = this.bootEl.querySelector<HTMLElement>(".emu-boot__steps")!;
    list.textContent = "";
    this.bootRows.length = 0;
    BOOT_STEP_LABELS(this.installCount).forEach((text) => {
      const li = document.createElement("li");
      li.className = "emu-boot__step";
      const ico = document.createElement("span");
      ico.className = "emu-boot__ico";
      const label = document.createElement("span");
      label.className = "emu-boot__label";
      label.textContent = text;
      const time = document.createElement("span");
      time.className = "emu-boot__time";
      li.append(ico, label, time);
      list.append(li);
      this.bootRows.push(li);
    });
    this.paintBoot();
  }

  private resetBootSteps(): void {
    this.bootStep = 0;
    this.bootStepMs.length = 0;
    this.installing = false;
    this.bootStepStartedAt = Date.now();
    this.paintBoot();
  }

  /** A boot-progress note arrived: move the stepper forward (never back) and time the steps it finished. */
  private advanceBoot(msg: string): void {
    if (this.state !== "booting") return;
    const next = bootStepFor(msg, this.bootStep);
    if (next === this.bootStep) return;
    const now = Date.now();
    // A step has a measured time only when we moved exactly one step; jumped-over steps show none.
    // (Boot-progress notes carry no boot generation, so a late note from a superseded
    // boot can still nudge the stepper: a known limit.)
    if (next === this.bootStep + 1) this.bootStepMs[this.bootStep] = now - this.bootStepStartedAt;
    this.bootStepStartedAt = now;
    this.bootStep = next;
    this.paintBoot();
  }

  private paintBoot(): void {
    this.bootRows.forEach((li, i) => {
      const done = i < this.bootStep;
      const current = i === this.bootStep;
      li.classList.toggle("is-done", done);
      li.classList.toggle("is-current", current);
      if (current) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
      const ico = li.querySelector<HTMLElement>(".emu-boot__ico")!;
      ico.textContent = "";
      if (done) {
        ico.append(icon("check", { size: 14 }));
      } else if (current) {
        const sp = document.createElement("span");
        sp.className = "emu-boot__spin";
        sp.setAttribute("aria-hidden", "true");
        ico.append(sp);
      }
      li.querySelector<HTMLElement>(".emu-boot__time")!.textContent =
        done && this.bootStepMs[i] !== undefined ? formatStepTime(this.bootStepMs[i]) : "";
    });
    this.bootFill.style.width = `${((this.bootStep + 1) / 4) * 100}%`;
  }

  /** Show the stepper while booting, and the plain-word notice when stopped responding or a launch failed. */
  private syncBootOverlay(): void {
    const s = this.state;
    // Nothing of the new watch shows on the old layer while it slides out (layerIn
    // re-syncs once the new layer is in).
    this.bootEl.hidden = this.swapping || !(s === "booting" || (s === "live" && this.installing));
    const failed = s === "stopped" && this.launchFailed;
    const notice = !this.swapping && (failed || s === "unresponsive");
    this.noticeEl.hidden = !notice;
    if (!notice) return;
    this.noticeMsg.textContent = failed ? "The watch didn't start" : "The watch stopped responding";
    this.noticeDetail.textContent = failed ? this.lastFailDetail : "";
  }

  /** E: remove the launch-failure highlight ring from the Launch button. */
  private clearLaunchAttn(): void {
    this.launchFailed = false;
    this.relaunchBtn.classList.remove("emu-action--attn");
  }

  /** Reset the timeline quick-view toggle to off (called on any teardown from live). */
  private resetTimelinePeek(): void {
    this.timelinePeek = false;
    this.timelineBtn.setAttribute("aria-pressed", "false");
  }

  /**
   * Reflect the current time config in the non-system-time badge. Hidden for a
   * plain System / 1x / host-tz config; otherwise shows the custom date+time (for
   * a custom anchor) or a compact summary of divergence (frozen/accelerated/non-home-tz)
   * plus a live system-clock readout updated every 10 s. Driven by the
   * `pebble-studio:time-changed` window event (wired in main.ts).
   */
  setTimeBadge(cfg: TimeConfig | null, hostTz: string): void {
    this.timeCfg = cfg;
    this.hostTz = hostTz;
    this.renderTimeBadge();
    // Safety guard: a time-config change (system or custom) must never disturb
    // the live indicator. Re-assert the green "● Live" status/class iff live, so
    // the requirement holds even if some other path were to perturb it. Only the
    // separate badge element should reflect time config — never `this.status`.
    if (this.state === "live") {
      this.status.textContent = ""; // the caption dot says Running
      this.status.classList.remove("emu-status--dead");
      this.status.classList.add("emu-status--live");
    }
  }

  private renderTimeBadge(): void {
    const cfg = this.timeCfg;
    if (!cfg) { this.hideTimeBadge(); return; }
    const parts: string[] = [];
    const speed = (): string => `${RATE_MULT[cfg.rate]}\u00D7 speed`;
    if (cfg.source === "custom") {
      const d = new Date(cfg.customWallMs); // UTC-naive → read via getUTC*
      const label = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()} ` +
        fmtHM(d.getUTCHours(), d.getUTCMinutes(), cfg.hour24);
      parts.push(cfg.rate === "frozen" ? "Paused" : cfg.rate !== "1x" ? speed() : "Custom time");
      parts.push(label);
    } else if (cfg.rate !== "1x" || cfg.timezone !== this.hostTz) {
      if (cfg.rate === "frozen") parts.push("Paused");
      else if (cfg.rate !== "1x") parts.push(speed());
      if (cfg.timezone !== this.hostTz) parts.push(cfg.timezone.split("/").pop()?.replace(/_/g, " ") ?? cfg.timezone);
    }
    if (parts.length === 0) { this.hideTimeBadge(); return; }
    const now = new Date();
    parts.push(`System ${fmtHM(now.getHours(), now.getMinutes(), cfg.hour24)}`);
    // One span per part; the CSS gap separates them (no middle-dot strings).
    this.timeBadge.replaceChildren(...parts.map((t) => {
      const span = document.createElement("span");
      span.textContent = t;
      return span;
    }));
    this.timeBadge.hidden = false;
    this.startBadgeTicker();
  }

  private startBadgeTicker(): void {
    if (this.badgeTimer) return;
    this.badgeTimer = setInterval(() => this.renderTimeBadge(), 10_000);
  }

  private hideTimeBadge(): void {
    if (this.badgeTimer) { clearInterval(this.badgeTimer); this.badgeTimer = null; }
    this.timeBadge.hidden = true;
  }

  /**
   * J-runtime: toggle the diagnostics overlay (FPS + boot notes). Public so
   * main.ts/Settings can flip it live; also driven by the
   * `pebble-studio:diagnostics-changed` window event. When off, the overlay is
   * hidden, the rAF FPS sampler is stopped (zero overhead), and boot-progress
   * notes are dropped.
   */
  setDiagnostics(on: boolean): void {
    this.diagnostics = on;
    this.diagEl.hidden = !on;
    // Recording is permanent (subscribed in the constructor) — diagnostics only
    // controls visibility and the costly FPS sampler.
    if (on) this.renderDiag();
    this.syncFpsSampler();
  }

  /** Expand/collapse the diagnostics panel body (collapsed by default). */
  private setDiagExpanded(expanded: boolean): void {
    this.diagExpanded = expanded;
    this.diagBody.hidden = !expanded;
    this.diagToggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    this.diagToggle.querySelector(".emu-diag-caret")?.classList.toggle("is-open", expanded);
    if (expanded) this.renderDiag();
    // Toggling the diag body changes the stage's height; the stage observer re-fits.
  }

  /**
   * Record a discrete lifecycle/event entry (Live, crash reason, auto-relaunch,
   * boot error) into the persistent session log. Never collapses; re-renders the
   * panel if it's visible. Recording happens regardless of the diagnostics flag.
   */
  private logEvent(kind: "live" | "crash" | "relaunch" | "error" | "info", text: string): void {
    this.sessionLog.append(kind, text);
    if (this.diagnostics) this.renderDiag();
  }

  /**
   * Render the collapsible diagnostics panel: a one-line summary (always visible —
   * `~fps, N log lines, <latest note>`) plus, when expanded, the full timestamped
   * session log. Cheap; called on each fps tick and on every log change.
   */
  private renderDiag(): void {
    if (!this.diagnostics) return;
    const n = this.sessionLog.size;
    const summary = `~${this.fps} fps, ${n} log ${n === 1 ? "line" : "lines"}`;
    this.diagSummary.textContent = this.lastBootNote
      ? `${summary}, ${this.lastBootNote.split(BOOT_NOTE_SEP)[0]}`
      : summary;
    if (this.diagExpanded) {
      this.diagLog.textContent = this.sessionLog.toText() || "(empty)";
      // Keep the newest entries in view as the log grows.
      this.diagLog.scrollTop = this.diagLog.scrollHeight;
    }
  }

  /**
   * Copy text to the clipboard, returning whether it succeeded. `navigator.
   * clipboard.writeText` needs the `clipboard-write` permission, which the app's
   * blanket permission-check deny (main/index.ts — hardening for untrusted Clay
   * pages) refuses, so it rejects here. We fall back to a hidden-textarea
   * `execCommand("copy")`, which runs on the click's user gesture and doesn't go
   * through the permission system. Shared by both copy buttons.
   */
  private async writeClipboard(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }

  /** Copy the full session log to the clipboard, with brief button feedback. */
  private async copySessionLog(): Promise<void> {
    const ok = await this.writeClipboard(this.sessionLog.toText());
    const btn = this.diagCopyBtn;
    const prev = btn.textContent;
    btn.textContent = ok ? "Copied!" : "Copy failed";
    setTimeout(() => { btn.textContent = prev; }, 1500);
  }

  /** Show/hide the emulator-logs panel per the setting; back-fill from history
   * the first time it is shown so the user sees prior lines retroactively. */
  private syncEmuLogsPanel(): void {
    const el = this.el.querySelector<HTMLElement>("#emu-logs")!;
    el.hidden = !this.emuLogsEnabled;
    if (this.emuLogsEnabled && !this.emuLogsBackfilled && this.emuLogLines.length === 0) {
      this.emuLogsBackfilled = true; // set optimistically so a second sync can't re-query
      void window.studio.getAppLogHistory().then((lines) => {
        // Live lines can stream in (via onAppLog) between this query being issued
        // and it resolving. The old `length === 0` recheck then dropped the whole
        // history; instead PREPEND the (older) history in front of any live lines
        // so nothing is lost, then re-apply the cap.
        if (lines.length > 0) {
          this.emuLogLines.unshift(...lines);
          const overflow = this.emuLogLines.length - EMU_LOGS_CAP;
          if (overflow > 0) this.emuLogLines.splice(0, overflow);
        }
        if (this.emuLogsExpanded) this.renderEmuLog();
        this.renderEmuLogSummary();
      });
    }
    this.renderEmuLogSummary();
  }

  /** Refresh the collapsed emu-logs line-count summary at most ~every 250ms. */
  private scheduleEmuLogSummary(): void {
    if (this.emuLogSummaryThrottle !== null) return;
    this.emuLogSummaryThrottle = setTimeout(() => {
      this.emuLogSummaryThrottle = null;
      this.renderEmuLogSummary();
    }, 250);
  }

  /** Filter the emulator log to lines containing any of the given terms (case-insensitive),
   * or clear it with null. A filter opens the panel so the result is visible. */
  setLogFilter(text: string | string[] | null): boolean {
    const terms = (text === null ? [] : Array.isArray(text) ? text : [text])
      .map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0);
    this.emuLogFilter = terms.length > 0 ? terms : null;
    this.el.querySelector<HTMLElement>("#emu-logs-clear-filter")!.hidden = this.emuLogFilter === null;
    if (this.emuLogFilter && this.emuLogsEnabled) this.setEmuLogsExpanded(true);
    else if (this.emuLogsExpanded) this.renderEmuLog();
    this.renderEmuLogSummary();
    // False when a filter was asked for but the log panel is switched off in Settings.
    return this.emuLogFilter === null || this.emuLogsEnabled;
  }

  private visibleEmuLogLines(): string[] {
    const f = this.emuLogFilter;
    return f ? this.emuLogLines.filter((l) => { const x = l.toLowerCase(); return f.some((t) => x.includes(t)); }) : this.emuLogLines;
  }

  private setEmuLogsExpanded(expanded: boolean): void {
    this.emuLogsExpanded = expanded;
    const body = this.el.querySelector<HTMLElement>("#emu-logs-body")!;
    const toggle = this.el.querySelector<HTMLButtonElement>("#emu-logs-toggle")!;
    body.hidden = !expanded;
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    toggle.querySelector(".emu-diag-caret")?.classList.toggle("is-open", expanded);
    if (expanded) this.renderEmuLog();
  }

  private renderEmuLogSummary(): void {
    const n = this.emuLogLines.length;
    const summary = this.el.querySelector<HTMLElement>("#emu-logs-summary")!;
    summary.textContent = `Emulator logs, ${n} ${n === 1 ? "line" : "lines"}${this.emuLogFilter ? " (filtered)" : ""}`;
  }

  private renderEmuLog(): void {
    const pre = this.el.querySelector<HTMLElement>("#emu-logs-log")!;
    pre.textContent = this.visibleEmuLogLines().join("\n") || (this.emuLogFilter ? "(no matching lines)" : "(no logs yet)");
    pre.scrollTop = pre.scrollHeight;
    this.renderEmuLogSummary();
  }

  private async copyEmuLog(): Promise<void> {
    const ok = await this.writeClipboard(this.visibleEmuLogLines().join("\n"));
    const btn = this.el.querySelector<HTMLButtonElement>("#emu-logs-copy")!;
    const prev = btn.textContent;
    btn.textContent = ok ? "Copied!" : "Copy failed";
    setTimeout(() => { btn.textContent = prev; }, 1500);
  }

  /**
   * J-runtime: start/stop the rAF FPS sampler so it runs ONLY while diagnostics
   * is on and the emulator is live (no overhead otherwise). Each frame we read a
   * small region of the noVNC canvas, hash it, and compare to the previous frame;
   * the count of CHANGED frames over a 1s window is the "~fps" (QEMU VNC only
   * pushes on change, so this is a best-effort liveness rate, not vsync).
   */
  private syncFpsSampler(): void {
    const shouldRun = this.diagnostics && this.state === "live";
    if (shouldRun && this.fpsRaf === null) {
      this.fpsChanged = 0;
      this.fpsWindowStart = performance.now();
      this.fpsPrevSig = -1;
      this.fpsRaf = requestAnimationFrame(this.sampleFps);
    } else if (!shouldRun && this.fpsRaf !== null) {
      cancelAnimationFrame(this.fpsRaf);
      this.fpsRaf = null;
      this.fps = 0;
    }
  }

  /** One rAF tick of the FPS sampler (bound; re-schedules itself while running). */
  private readonly sampleFps = (now: number): void => {
    if (!this.diagnostics || this.state !== "live") {
      this.fpsRaf = null;
      return;
    }
    const sig = this.sampleCanvasSignature();
    if (sig !== null && sig !== this.fpsPrevSig) {
      this.fpsChanged++;
      this.fpsPrevSig = sig;
    }
    if (now - this.fpsWindowStart >= 1000) {
      this.fps = this.fpsChanged;
      this.fpsChanged = 0;
      this.fpsWindowStart = now;
      this.renderDiag();
    }
    this.fpsRaf = requestAnimationFrame(this.sampleFps);
  };

  /**
   * Read a small region of the noVNC canvas and reduce it to a cheap integer
   * signature for frame-change detection. Returns null if no canvas is present
   * yet. Uses a tiny reusable offscreen 2D context (drawImage-downscale) so it's
   * a fixed, small per-frame cost regardless of screen size.
   */
  private sampleCanvasSignature(): number | null {
    // Exclude #emu-sunlight — it's the overlay we write, not the noVNC source.
    const canvas = this.findVncCanvas();
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    // 32×32 (was 8×8): a coarse 8×8 downscale averages small updates — a single
    // ticking digit or a few-pixel animation step — into unchanged cells, so the
    // hash misses them and "~fps" under-reads. A finer grid registers those
    // changes and still costs ~1k pixels per tick (negligible).
    const N = 32;
    if (!this.fpsSampleCtx) {
      const off = document.createElement("canvas");
      off.width = N;
      off.height = N;
      this.fpsSampleCtx = off.getContext("2d", { willReadFrequently: true });
    }
    const ctx = this.fpsSampleCtx;
    if (!ctx) return null;
    try {
      ctx.drawImage(canvas, 0, 0, N, N);
      const data = ctx.getImageData(0, 0, N, N).data;
      // FNV-1a-ish hash over the downscaled pixels.
      let h = 0x811c9dc5;
      for (let i = 0; i < data.length; i += 4) {
        h ^= data[i] + (data[i + 1] << 3) + (data[i + 2] << 6);
        h = Math.imul(h, 0x01000193);
      }
      return h | 0;
    } catch {
      // Cross-origin/tainted canvas (shouldn't happen for noVNC) → bail.
      return null;
    }
  }

  /**
   * Issue 2: start/stop the live sunlight overlay. Runs ONLY when the setting is
   * on AND the emulator is live (mirrors syncFpsSampler — zero cost otherwise).
   * The overlay canvas re-draws the noVNC canvas through applySunlightLut every
   * frame, so it is pixel-identical to the screenshot/GIF correction. It lives
   * inside #emu-screen, which is sized screen × scale, so it covers the screen at every zoom.
   */
  private syncSunlightOverlay(): void {
    const run = shouldRunLiveSunlight(this.state, this.liveSunlight);
    if (run && this.sunlightRaf === null) {
      this.sunlightRaf = requestAnimationFrame(this.drawSunlightFrame);
    } else if (!run && this.sunlightRaf !== null) {
      cancelAnimationFrame(this.sunlightRaf);
      this.sunlightRaf = null;
      this.teardownSunlightOverlay();
    }
  }

  /** Remove the overlay canvas and un-hide the noVNC canvas. The overlay is
   * REMOVED (not just `hidden`): `.emu-screen canvas { display: block }` outranks
   * the `[hidden]` attribute, so hiding it left the last corrected frame frozen on
   * top of the live (still-updating) noVNC canvas. drawSunlightFrame re-creates the
   * overlay on demand when correction is re-enabled. */
  private teardownSunlightOverlay(): void {
    const overlay = this.screenHost.querySelector<HTMLCanvasElement>("#emu-sunlight");
    if (overlay) overlay.remove();
    this.sunlightPrev = null;
    const vncCanvas = this.findVncCanvas();
    if (vncCanvas) restoreCanvasFromSunlightOverlay(vncCanvas);
  }

  /** The noVNC-rendered canvas (the overlay canvas is excluded by id). */
  private findVncCanvas(): HTMLCanvasElement | null {
    const all = Array.from(this.screenHost.querySelectorAll("canvas"));
    return (all.find((c) => c.id !== "emu-sunlight") as HTMLCanvasElement) ?? null;
  }

  /** One rAF tick: correct the noVNC frame onto the overlay. Re-schedules itself. */
  private readonly drawSunlightFrame = (): void => {
    if (!shouldRunLiveSunlight(this.state, this.liveSunlight)) { this.sunlightRaf = null; return; }
    const src = this.findVncCanvas();
    let overlay = this.screenHost.querySelector<HTMLCanvasElement>("#emu-sunlight");
    if (!overlay) {
      overlay = document.createElement("canvas");
      overlay.id = "emu-sunlight";
      overlay.className = "emu-sunlight";
      this.screenHost.appendChild(overlay);
      this.sunlightPrev = null;
    }
    if (src && src.width > 0 && src.height > 0) {
      const w = src.width, h = src.height;
      if (overlay.width !== w) overlay.width = w;
      if (overlay.height !== h) overlay.height = h;
      if (!this.sunlightScratch) this.sunlightScratch = document.createElement("canvas");
      const scratch = this.sunlightScratch;
      if (scratch.width !== w) scratch.width = w;
      if (scratch.height !== h) scratch.height = h;
      const sctx = scratch.getContext("2d", { willReadFrequently: true });
      const octx = overlay.getContext("2d");
      if (sctx && octx) {
        try {
          sctx.drawImage(src, 0, 0);
          const img = sctx.getImageData(0, 0, w, h);
          // Exact change gate: compare the raw (pre-LUT) pixels with the last
          // drawn frame, early-exit on the first difference. Unchanged → skip
          // the LUT and the putImageData. Size change / forced reset redraws.
          const raw = new Uint32Array(img.data.buffer, img.data.byteOffset, img.data.byteLength >> 2);
          const prev = this.sunlightPrev;
          if (prev && prev.length === raw.length && this.sunlightPrevW === w) {
            let same = true;
            for (let i = 0; i < raw.length; i++) { if (raw[i] !== prev[i]) { same = false; break; } }
            if (same) {
              this.sunlightRaf = requestAnimationFrame(this.drawSunlightFrame);
              return;
            }
          }
          // Snapshot before the LUT (it rewrites img.data in place); record it only
          // once the draw succeeded, so a throw here retries the next static frame.
          const snap = raw.slice();
          applySunlightLut(img.data as unknown as Uint8Array);
          octx.putImageData(img, 0, 0);
          this.sunlightPrev = snap;
          this.sunlightPrevW = w;
          // Show the corrected overlay instead of the raw frame, but keep the
          // source canvas hit-testable so noVNC still receives touch/click input
          // (the overlay is pointer-events:none and events fall through to it).
          hideCanvasForSunlightOverlay(src);
        } catch { /* tainted/transient — skip this frame */ }
      }
    }
    this.sunlightRaf = requestAnimationFrame(this.drawSunlightFrame);
  };

  /**
   * Switch to a new platform's frame WITHOUT booting. Used by manual mode (both
   * startup and model switches): apply the new geometry, leave the emulator
   * stopped, and show "Launch". Any live VNC is torn down first.
   */
  loadChrome(platformId: PlatformId): void {
    // A new boot generation invalidates any in-flight boot from a prior model.
    this.bootGen++;
    this.currentPlatform = platformId;
    this.disconnectVnc();
    this.beginSwitch();
    this.clearLaunchAttn(); // a different watch starts with no failure shown
    this.applyGeometry(platformId);
    this.state = "stopped";
    this.status.textContent = "";
    this.status.classList.remove("emu-status--live");
    this.status.classList.remove("emu-status--dead");
    this.updateLifecycleButtons();
  }

  /**
   * Boot a platform: capture a fresh boot generation, morph to its geometry, and
   * start the backend. When start() resolves, connect VNC and go `live` ONLY if
   * this boot's gen is still current — otherwise a force-close (or a newer boot)
   * superseded us, so bail silently without touching state. Assumes any previous
   * emulator is already stopped (the caller handles that).
   */
  private async boot(platformId: PlatformId): Promise<void> {
    const info = getPlatform(platformId);
    const gen = ++this.bootGen;

    this.pendingLaunch = null; // this boot supersedes any queued launch
    this.state = "booting";
    this.bootAborted = false;
    this.emuLogLines.length = 0;
    this.emuLogsBackfilled = false; // fresh boot → allow a re-backfill if re-shown
    if (this.emuLogsEnabled && this.emuLogsExpanded) this.renderEmuLog();
    this.currentPlatform = platformId;
    // The session log is NOT wiped on boot (it persists across launch/crash so a
    // crash can be inspected after the fact) — just mark the start of this attempt.
    this.logEvent("info", `Booting ${info.label}`);
    this.clearLaunchAttn(); // E: a new attempt clears any prior failure highlight
    this.disconnectVnc();
    this.beginSwitch();
    this.applyGeometry(platformId);
    this.setWaking(true);
    this.resetBootSteps();
    this.status.textContent = `Booting ${info.label}…`;
    this.status.classList.remove("emu-status--live");
    this.status.classList.remove("emu-status--dead");
    this.updateLifecycleButtons();

    // How many apps the last step will install (label only; a failed read keeps
    // "Install apps"). Listed alongside start(), not in front of it.
    let appCountP: Promise<number>;
    try {
      appCountP = Promise.resolve(window.studio.libList())
        .then((list) => (Array.isArray(list) ? list.length : 0), () => 0);
    } catch { appCountP = Promise.resolve(0); /* keep the generic label */ }
    let startP: Promise<Awaited<ReturnType<typeof window.studio.start>>>;
    try {
      startP = Promise.resolve(window.studio.start(platformId));
    } catch (err) {
      startP = Promise.reject(err);
    }
    startP.catch(() => { /* handled below; keeps a superseded boot's rejection from going unhandled */ });
    const appCount = await appCountP;
    if (gen !== this.bootGen) return;
    this.setInstallCount(appCount);

    let ep;
    try {
      ep = await startP;
    } catch (err) {
      // start() failed or was aborted. Only react if we're still the current
      // boot; otherwise a force-close/newer boot owns the state now.
      if (gen !== this.bootGen) return;
      this.state = "stopped";
      if (/BootAborted/.test(errText(err))) {
        // The main process cancelled this boot on purpose (an SDK switch or a
        // firmware change tore it down); the caller boots again on the new SDK.
        this.bootAborted = true;
        this.status.textContent = "";
        this.status.classList.remove("emu-status--live");
        this.status.classList.remove("emu-status--dead");
        this.logEvent("info", `Boot of ${info.label} cancelled`);
        this.updateLifecycleButtons();
        return;
      }
      this.status.textContent = `Failed to start ${info.label}`;
      this.status.classList.remove("emu-status--live");
      this.status.classList.remove("emu-status--dead");
      // E: draw the eye to the Launch button; the caption reads Error.
      this.launchFailed = true;
      this.lastFailDetail = errText(err);
      console.error("[emu] start failed", err);
      this.logEvent("error", `Failed to start ${info.label}: ${errText(err)}`);
      this.updateLifecycleButtons();
      return;
    }

    // Superseded while start() was settling (force-close or another boot) — bail
    // silently; the owner of the new gen already drives the UI.
    if (gen !== this.bootGen) return;

    this.state = "live";
    if (this.installCount > 0) {
      this.installing = true;
      this.bootStep = 3;
      this.paintBoot();
    }
    this.reapplyBacklight();
    this.clearLaunchAttn(); // E: success clears the failure highlight
    this.status.textContent = ""; // the caption dot says Running
    this.status.classList.remove("emu-status--dead");
    this.status.classList.add("emu-status--live");
    this.lastEp = ep as { host: string; port: number; wsPath: string };
    const vnc = connectVnc(this.screenHost, this.lastEp, info.touch, () => {
      if (gen === this.bootGen && this.vnc === vnc) this.powerOnReveal();
    });
    this.vnc = vnc;
    this.updateLifecycleButtons();
    // If this boot followed an auto-relaunch, give it a chance to prove healthy:
    // staying live past AUTO_RELAUNCH_HEALTHY_MS resets the consecutive-crash
    // budget (a crash before then keeps counting, capping a thrash loop).
    this.armAutoRelaunchReset();
    // Boot succeeded — mark it in the session log (NOT cleared; the boot steps stay
    // so a "loads then crashes" sequence shows the boot + the crash together).
    this.logEvent("live", "Live");

    // Install library apps FIRST so the user's watchface appears on screen as
    // soon as possible after "Live" — `pebble install` launches the app it pushes.
    // Health activation used to run BEFORE this and AWAIT a retry loop of up to
    // ~10s, which delayed the watchface (and let its bridge traffic crowd out the
    // install's auto-launch, so the watch sat on the launcher and the user had to
    // open the watchface by hand). Health is a system-level BlobDB pref that needs
    // no app installed, so it can safely follow the install and run in the
    // background without blocking the watchface.
    try {
      const res = await window.studio.libInstallAll();
      // Apps the watch refused (e.g. built with a newer SDK): the Apps panel says which and why.
      if (gen === this.bootGen && res && res.failed.length > 0) {
        window.dispatchEvent(new CustomEvent("pebble-studio:lib-install-failed", { detail: res.failed }));
      }
    } catch (err) {
      console.error("[emu] libInstallAll failed", err);
    }
    if (gen === this.bootGen) {
      this.installing = false;
      this.syncBootOverlay();
    }
    // The loaded-app set just changed — tell the App Library to refresh its
    // "N loaded" count + pills (it only otherwise refreshes on a drop/pick).
    window.dispatchEvent(new Event("pebble-studio:apps-changed"));

    // Activate Pebble Health in the BACKGROUND (not awaited) so it never delays
    // the watchface. The modern boards (emery/gabbro/flint) ALSO need this runtime
    // activation — modern PebbleOS ships Health tracking OFF by default
    // (ACTIVITY_DEFAULT_PREFERENCES.tracking_enabled = false), so the Health app
    // shows "Enable Pebble Health" until we insert the activityPreferences pref.
    // They always activate; the "Activate Pebble Health on boot" toggle only
    // governs the legacy boards.
    const MODERN_HEALTH_BOARDS = new Set<PlatformId>(["emery", "gabbro", "flint"]);
    const healthOnBoot =
      (this.currentPlatform != null && MODERN_HEALTH_BOARDS.has(this.currentPlatform)) ||
      localStorage.getItem("pebble-studio:health-activate-on-boot") !== "false";
    if (healthOnBoot) void this.activateHealthOnBoot(gen);
  }

  /**
   * Idempotently activate Pebble Health after a boot, retrying until it lands.
   * Runs in the BACKGROUND (callers must NOT await it) so it never delays the
   * watchface. `window.studio.activateHealth()` already retries internally with a
   * fast, early-exit loop (~3s worst case per call); a single bridge-not-ready
   * miss can still happen on a slow boot, so we make a few spaced attempts. Bails
   * the moment the boot is superseded (force-close / relaunch) so a stale boot
   * never writes to the new emulator.
   */
  private async activateHealthOnBoot(gen: number): Promise<void> {
    const HEALTH_BOOT_ATTEMPTS = 4;
    const HEALTH_BOOT_RETRY_MS = 1500;
    let lastStatus: number | null = null;
    for (let attempt = 0; attempt < HEALTH_BOOT_ATTEMPTS; attempt++) {
      if (gen !== this.bootGen || this.state !== "live") return; // superseded — stop
      try {
        const r = await window.studio.activateHealth();
        lastStatus = r.status;
        if (r.ok) {
          this.logEvent("live", "Pebble Health activated");
          return;
        }
      } catch (e) {
        console.warn("[health] activate failed", e);
      }
      if (attempt < HEALTH_BOOT_ATTEMPTS - 1) {
        await new Promise<void>((res) => setTimeout(res, HEALTH_BOOT_RETRY_MS));
      }
    }
    if (gen !== this.bootGen) return;
    if (lastStatus != null) this.logEvent("info", `Pebble Health activation returned status ${lastStatus}`);
    else this.logEvent("info", "Pebble Health: activation not confirmed (bridge never became ready)");
  }

  /**
   * PNG of the logical screen only (no frame): the noVNC framebuffer at the
   * watch's native size, round models masked to a circle. Null when not live
   * or no framebuffer is available.
   */
  async snapshotPng(): Promise<Uint8Array | null> {
    if (this.state !== "live" || !this.currentPlatform) return null;
    const src = this.findVncCanvas();
    if (!src || src.width === 0 || src.height === 0) return null;
    const p = getPlatform(this.currentPlatform);
    const out = document.createElement("canvas");
    out.width = p.width;
    out.height = p.height;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    if (p.round) {
      ctx.beginPath();
      ctx.arc(p.width / 2, p.height / 2, Math.min(p.width, p.height) / 2, 0, Math.PI * 2);
      ctx.clip();
    }
    ctx.imageSmoothingEnabled = false;
    try {
      ctx.drawImage(src, 0, 0, p.width, p.height);
    } catch {
      return null;
    }
    // A face that has not painted yet is uniform: never overwrite a good thumbnail with it.
    if (isBlankFrame(ctx.getImageData(0, 0, p.width, p.height).data)) return null;
    const blob = await new Promise<Blob | null>((res) => out.toBlob(res, "image/png"));
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** Whether the emulator is currently live (VNC connected). Injected into
   * AppLibrary so it can queue installs instead of hitting a dead emulator. */
  isLive(): boolean {
    return this.state === "live";
  }

  /** Live, booting or unresponsive: an SDK change tears this down, so it must
   * be booted again afterwards (see relaunchAfterSdkChange). */
  isActive(): boolean {
    return this.state === "live" || this.state === "booting" || this.state === "unresponsive";
  }

  /**
   * After an SDK change the main process tore the emulator down (cancelling an
   * in-flight boot with BootAborted). Boot the same board again on the new SDK:
   * relaunch a live/unresponsive one, supersede a boot still settling, or reboot
   * one whose boot was cancelled. A plainly stopped emulator is left alone.
   */
  async relaunchAfterSdkChange(): Promise<void> {
    const id = this.currentPlatform;
    if (!id) return;
    if (this.state === "live" || this.state === "unresponsive") return this.relaunch();
    if (this.state === "booting") {
      // Started during the change (main waited out the swap): it boots the new SDK.
      if (this.bootGen > this.sdkChangeBootGen) return;
      // A stale boot still settling: stop it first, as forceClose does, so two
      // boots never race for the ports. (stopEmulator, not forceClose: the boot
      // below is this path's own, so a queued launch must not boot as well.)
      await this.stopEmulator();
    } else if (!(this.state === "stopped" && this.bootAborted)) {
      return;
    }
    await this.boot(id);
  }

  /** An SDK change is starting: the main process will tear the emulator down.
   * Launch stays blocked until the matching endSdkChange(). */
  beginSdkChange(): void {
    if (this.sdkChangeDepth++ === 0) this.sdkChangeBootGen = this.bootGen;
    this.updateLifecycleButtons();
  }

  /** Balance one beginSdkChange() (floored at 0). */
  endSdkChange(): void {
    this.sdkChangeDepth = Math.max(0, this.sdkChangeDepth - 1);
    this.updateLifecycleButtons();
  }

  /**
   * Launch: boot the currently-selected platform. Valid from `stopped` with a
   * platform selected. While a stop is in flight (Stop, or a manual model switch
   * tearing the old watch down) it is queued instead — the button reads
   * "Launching…" and the watch boots once the newest stop finishes. Ignored
   * otherwise (spam/re-entrancy guard).
   */
  async launch(): Promise<void> {
    if (this.sdkChangeDepth > 0) return;
    if (this.stopsInFlight > 0) {
      const platform = this.launchTarget();
      if (!platform) return;
      this.pendingLaunch = { platform };
      this.updateLifecycleButtons();
      return;
    }
    if (this.state !== "stopped" || !this.currentPlatform) return;
    await this.boot(this.currentPlatform);
  }

  /** The watch a Launch would boot: the one a model switch is heading to, else the current one. */
  private launchTarget(): PlatformId | null {
    return this.switching?.platform ?? this.currentPlatform;
  }

  /**
   * Boot the queued launch, if any (called when the newest stop has finished and
   * the view is stopped). Dropped while an SDK change blocks Launch.
   */
  private async bootPendingLaunch(): Promise<void> {
    const queued = this.pendingLaunch;
    this.pendingLaunch = null;
    if (queued && this.state === "stopped" && this.sdkChangeDepth === 0) {
      await this.boot(queued.platform);
      return;
    }
    this.updateLifecycleButtons();
  }

  /**
   * Arm (or re-arm) the healthy-stretch timer: if no auto-relaunches are pending
   * (count 0) there is nothing to reset, so skip. Otherwise schedule a reset of
   * the consecutive-crash budget once the run has stayed live long enough.
   */
  private armAutoRelaunchReset(): void {
    this.clearAutoRelaunchResetTimer();
    if (this.autoRelaunchCount === 0) return;
    this.autoRelaunchResetTimer = setTimeout(() => {
      this.autoRelaunchResetTimer = null;
      this.autoRelaunchCount = 0;
    }, AUTO_RELAUNCH_HEALTHY_MS);
  }

  /** Cancel any pending healthy-stretch reset. */
  private clearAutoRelaunchResetTimer(): void {
    if (this.autoRelaunchResetTimer !== null) {
      clearTimeout(this.autoRelaunchResetTimer);
      this.autoRelaunchResetTimer = null;
    }
  }

  /**
   * Relaunch: stop the current emulator then boot the same platform. Only when
   * live or unresponsive. `auto` distinguishes an automatic crash-recovery
   * relaunch (keeps the consecutive-crash count) from a user-initiated one (a
   * deliberate click is a fresh start, so the count resets).
   */
  async relaunch(opts?: { auto?: boolean }): Promise<void> {
    if ((this.state !== "live" && this.state !== "unresponsive") || !this.currentPlatform) return;
    if (!opts?.auto) {
      this.autoRelaunchCount = 0; // manual relaunch → fresh recovery budget
      this.clearAutoRelaunchResetTimer();
    }
    const id = this.currentPlatform;
    // Capture the boot generation up front so a force-close during the "Stopping…"
    // phase (which bumps bootGen) cancels the reboot: boot() re-captures the
    // generation on entry, so without this guard the awaited stop() would always be
    // followed by an un-cancellable boot of the emulator the user just killed.
    const gen = this.bootGen;
    this.resetTimelinePeek();
    this.state = "stopping";
    this.disconnectVnc();
    this.status.textContent = "Stopping…";
    this.status.classList.remove("emu-status--live");
    this.status.classList.remove("emu-status--dead");
    this.updateLifecycleButtons();
    try {
      await window.studio.stop();
    } catch (err) {
      console.warn("[emu] stop() during relaunch failed (ignored):", err);
    }
    // A force-close (or another boot) superseded this relaunch while stop() was in
    // flight — abandon the reboot; the new owner already drives the UI/backend.
    if (gen !== this.bootGen) return;
    // Backend cleared "loaded" on stop — clear the pills now; the reboot's
    // libInstallAll will repopulate them once the apps re-install.
    window.dispatchEvent(new Event("pebble-studio:apps-changed"));
    await this.boot(id);
  }

  /**
   * Force-close: the override. Allowed from booting/live/stopping (no-op when
   * already stopped). Increments bootGen so any in-flight boot bails when its
   * start() finally settles, then aborts + stops the backend (ignoring errors)
   * and returns to a stopped idle state. Works even mid-boot/mid-relaunch — it
   * is the interrupt that reaps hung processes. Also cancels a queued launch; a
   * Launch clicked while THIS stop is in flight boots once it finishes (unless a
   * newer stop has started since).
   */
  async forceClose(): Promise<void> {
    // Stop always cancels a queued launch and a switch's pending boot, whatever
    // `state` reads (overlapping stops can leave it "stopped" mid-teardown).
    if (this.pendingLaunch) { this.pendingLaunch = null; this.updateLifecycleButtons(); }
    if (this.switching) this.switching.cancelled = true;
    if (this.state === "stopped") return;
    if (await this.stopEmulator()) await this.bootPendingLaunch();
  }

  /**
   * The force-close teardown itself (no queued-launch handling). Resolves true
   * when no newer stop started while this one was in flight, i.e. it is the stop
   * a queued launch was waiting on.
   */
  private async stopEmulator(): Promise<boolean> {
    const stopGen = ++this.stopGen;
    this.stopsInFlight++;
    try {
      await this.teardownEmulator();
    } finally {
      this.stopsInFlight--;
    }
    return stopGen === this.stopGen;
  }

  private async teardownEmulator(): Promise<void> {
    this.resetTimelinePeek();
    // A deliberate force-close ends any crash-recovery cycle — reset the budget.
    this.autoRelaunchCount = 0;
    this.clearAutoRelaunchResetTimer();
    const gen = ++this.bootGen; // invalidate any in-flight boot
    this.state = "stopping";
    this.status.textContent = "Stopping…";
    this.status.classList.remove("emu-status--live");
    this.status.classList.remove("emu-status--dead");
    this.updateLifecycleButtons();
    try {
      await window.studio.abort();
    } catch (err) {
      console.warn("[emu] abort() during force-close failed (ignored):", err);
    }
    try {
      await window.studio.stop();
    } catch (err) {
      console.warn("[emu] stop() during force-close failed (ignored):", err);
    }
    // Only the newest owner of the view settles it: a newer stop, boot or chrome
    // load since this teardown began owns `state` now, so a stale teardown that
    // finishes late must not knock a newer boot (or stop) back to "stopped".
    if (gen === this.bootGen) {
      this.disconnectVnc();
      this.state = "stopped";
      this.status.textContent = "";
      this.status.classList.remove("emu-status--live");
      this.status.classList.remove("emu-status--dead");
      this.updateLifecycleButtons();
    }
    // The backend cleared its "loaded" set in teardown — refresh the App Library
    // so the "● loaded" pills disappear now that nothing is running.
    window.dispatchEvent(new Event("pebble-studio:apps-changed"));
  }

  /** Main's backlight controller clears always-on on every teardown (stop, relaunch,
   *  bridge recovery, weather reboot), so re-send the saved toggle each time the
   *  watch goes live. Nothing is sent while it is off. */
  private reapplyBacklight(): void {
    if (!loadBacklightAlways()) return;
    void window.studio.backlightAlways(true).catch((err: unknown) => {
      console.warn("[emu] re-applying the always-on backlight failed:", err);
    });
  }

  /** Disconnect VNC without stopping the backend. */
  private disconnectVnc(): void {
    this.setWaking(false);
    this.screenFrame.classList.remove(REVEAL_CLASS);
    if (this.vnc) {
      this.vnc.disconnect();
      this.vnc = null;
    }
    this.screenHost.innerHTML = "";
  }

  /**
   * Enter a model switch: blank the live screen (it's torn down / re-booting
   * anyway) and the caption, so old pixels never show inside the new frame.
   */
  private beginSwitch(): void {
    this.captionName.textContent = "";
    this.captionSpec.textContent = "";
    this.screenHost.innerHTML = "";
  }

  /**
   * The waking-glass sweep over the screen host (a CSS ::after loop, see app.css).
   * Never under reduced motion. Purely visual: nothing in boot or VNC waits on it.
   */
  private setWaking(on: boolean): void {
    this.wakingWanted = on;
    if (on) this.screenFrame.classList.remove(REVEAL_CLASS);
    this.screenFrame.classList.toggle(WAKING_CLASS, on && !this.swapping && !reducedMotion());
  }

  /** First VNC frame: end the sweep and run the one-shot power-on reveal (the class is
   * dropped on its animationend). The screen is already showing; this never delays it. */
  private powerOnReveal(): void {
    this.setWaking(false);
    if (!reducedMotion()) this.screenFrame.classList.add(REVEAL_CLASS);
  }

  /** Show the new watch's frame (slide, see showFrame), caption and finish row. */
  private applyGeometry(platformId: PlatformId): void {
    this.showFrame(platformId);
    this.paintCaption();
    this.buildFinishRow(platformId);
  }

  /** One 22 px swatch per finish of `p` (front colour, the side or strap colour on its
   *  right half), each labelled with the finish name; a click sets that finish. */
  private buildFinishRow(p: PlatformId): void {
    if (this.finishRowFor === p) return;
    this.finishRowFor = p;
    const swatches = FINISHES[p].map((f) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "emu-finish__swatch";
      b.dataset.finish = f.key;
      b.setAttribute("aria-label", f.label);
      const dot = document.createElement("span");
      dot.className = "emu-finish__dot";
      dot.setAttribute("aria-hidden", "true");
      dot.style.setProperty("--front", f.front);
      dot.style.setProperty("--side", f.side === f.front ? f.strap : f.side);
      b.append(dot);
      b.addEventListener("click", () => this.setFinish(f.key));
      attachTooltip(b, f.label);
      return b;
    });
    this.finishSwatches.replaceChildren(...swatches);
    this.syncFinishRow(loadFinish(p));
  }

  /** Mark `key` pressed in the finish row and show its name. */
  private syncFinishRow(key: string): void {
    const p = this.finishRowFor;
    if (!p) return;
    const f = resolveFinish(p, key);
    for (const b of this.finishSwatches.querySelectorAll<HTMLButtonElement>("button")) {
      b.setAttribute("aria-pressed", String(b.dataset.finish === f.key));
    }
    this.finishName.textContent = f.label;
  }

  /**
   * Name the active backend in the stage caption's tooltip (it was the command
   * bar's backend pill). `null` means the backend failed to start.
   */
  setBackend(kind: string | null): void {
    this.backendTipDispose?.();
    this.backendTipDispose = attachTooltip(
      this.caption,
      kind === null ? "The emulator backend failed to start" : `Backend: ${kind}`,
    );
  }

  /**
   * Switch to a platform's chrome. With `opts.boot` (auto mode) stop any current
   * emulator then boot the new one; without it (manual mode) just morph to the
   * new chrome idle, leaving "Launch" for the user. This is the single entry
   * point used by startup and model switches.
   */
  async show(platformId: PlatformId, opts: { boot: boolean }): Promise<void> {
    // Re-selecting the board that is already live (or mid-boot) is a no-op: don't
    // tear down and reboot a perfectly good backend, and don't fire a duplicate
    // boot for one already in flight. Applies to both manual and auto — the
    // manual path also force-closes on a same-board select, which is just as
    // disruptive. Relaunch/retry and weather-apply reboots don't route through
    // show(), so they are never suppressed here (see shouldSkipReselect).
    if (shouldSkipReselect(this.currentPlatform, platformId, this.state)) return;
    // A switch away from a running watch slides to the picked one now, at the pick:
    // the stop below runs behind the slide and never waits on it. loadChrome/boot
    // stay after the stop (they take a new bootGen and set the state); their own
    // applyGeometry then finds the frame already showing (or sliding to) this watch.
    if (this.state !== "stopped") this.applyGeometry(platformId);
    if (!opts.boot) {
      // Manual mode: switching the model must not orphan a running backend.
      // loadChrome() only disconnects VNC — it leaves qemu/pypkjs/websockify alive
      // holding the VNC ports, and updateLifecycleButtons() then disables
      // Force-close (state goes "stopped"), so the user loses all control of it.
      // Fully stop it first. forceClose() no-ops when already stopped and swallows
      // errors if the backend is already down, so it can't wedge the switch.
      // A Launch clicked during that stop is queued for THIS watch (launchTarget),
      // and a launch already queued moves to it: the latest pick wins.
      if (this.state !== "stopped") {
        if (this.pendingLaunch) { this.pendingLaunch = { platform: platformId }; this.updateLifecycleButtons(); }
        const r = await this.stopForSwitch(platformId);
        if (r === "superseded") return;
        this.loadChrome(platformId);
        if (r === "newest") await this.bootPendingLaunch();
        return;
      }
      this.loadChrome(platformId);
      return;
    }
    // Auto: tear down any current emulator (the stop also invalidates any
    // in-flight boot via bootGen) before booting the new chrome. The boot below
    // supersedes any queued launch.
    if (this.state !== "stopped") {
      const r = await this.stopForSwitch(platformId);
      if (r === "superseded") return;
      if (r === "cancelled") { this.loadChrome(platformId); return; } // Stop was clicked: no boot
    }
    await this.boot(platformId);
  }

  /**
   * Stop the old watch on the way to `platformId` (a model switch). Resolves:
   *  - "superseded": a newer pick owns the switch, or a boot already started
   *    (a queued launch) — the caller does nothing more;
   *  - "cancelled": Stop was clicked meanwhile — load the chrome, never boot;
   *  - "newest" / "older": no newer stop started meanwhile (or one did).
   */
  private async stopForSwitch(platformId: PlatformId): Promise<"superseded" | "cancelled" | "newest" | "older"> {
    const switching = { platform: platformId, cancelled: false };
    this.switching = switching;
    const newest = await this.stopEmulator();
    if (this.switching !== switching) return "superseded";
    this.switching = null;
    if (this.state === "booting" || this.state === "live") return "superseded";
    if (switching.cancelled) return "cancelled";
    return newest ? "newest" : "older";
  }

  /**
   * Arm bridge-dead suppression ahead of a reboot driven entirely by the main
   * process (the weather-refresh flow). Must be called BEFORE the round-trip
   * that triggers the reboot, because the health monitor can emit bridge-dead
   * while the emulator is mid-restart. MUST be paired 1:1 with endExternalReboot
   * (call it from a `finally` so every begin is balanced on every exit path).
   */
  beginExternalReboot(): void {
    this.externalRebootDepth++;
  }

  /**
   * Balance one beginExternalReboot(). Suppression lifts only when the last
   * in-flight external reboot ends, so overlapping applies stay covered. Floored
   * at 0 so an unbalanced extra call can't wrap into a stuck-suppressed state.
   */
  endExternalReboot(): void {
    this.externalRebootDepth = Math.max(0, this.externalRebootDepth - 1);
  }

  /**
   * Reconnect VNC to the already-running emulator after a wipe+reboot triggered
   * externally (e.g. "Clear emulator", or applying simulated weather). Unlike
   * `show()` / `boot()`, this does NOT call `start()` (the emulator is already
   * booted) and does NOT call `libInstallAll()` (Clear leaves it empty; the
   * weather flow reinstalls in the main process).
   */
  async reconnectAfterClear(platformId: PlatformId): Promise<void> {
    // If we drove an external reboot, bridge-dead was suppressed throughout so
    // `state` stayed "live"; accept that case explicitly rather than depending on
    // the live/unresponsive guard, which a stray transition could otherwise have
    // tripped (black canvas). We only READ the depth here — the caller's `finally`
    // balances the begin/end, so suppression survives until the reconnect is done.
    const wasExternalReboot = this.externalRebootDepth > 0;
    if (!shouldReconnectAfterReboot(wasExternalReboot, this.state, !!this.currentPlatform)) return;
    const info = getPlatform(platformId);
    this.disconnectVnc();
    this.state = "live";
    this.reapplyBacklight();
    this.status.textContent = ""; // the caption dot says Running
    this.status.classList.remove("emu-status--dead");
    this.status.classList.add("emu-status--live");
    // The IPC handler already rebooted — re-use the endpoint from the last boot's
    // start() (falls back to the backend's pinned default only if we never booted).
    const ep = this.lastEp ?? { host: "localhost", port: 6080, wsPath: "/" };
    this.vnc = connectVnc(this.screenHost, ep, info.touch);
    this.updateLifecycleButtons();
  }

  /**
   * Create the four hit buttons ONCE (constructor). They are transparent hit
   * areas over the frame's drawn buttons, kept in `.emu-hits` (outside the masked
   * frame clip) and placed by layoutFrame from the model's button rects. A pointer press sends
   * hold, and release (pointer up, cancel, or leaving the button) sends release.
   */
  private createButtons(): void {
    this.buttonEls.length = 0;
    for (const id of HIT_IDS) {
      const el = document.createElement("button");
      el.type = "button";
      el.className = `emu-hit emu-hit--${id}`;
      el.dataset.button = id;
      el.title = id;
      const glow = document.createElement("span");
      glow.className = "emu-hit__glow";
      glow.setAttribute("aria-hidden", "true");
      el.appendChild(glow);
      let pressed = false;
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault(); // don't leave the button focused (avoids a stray focus ring)
        if (el.disabled) return; // Chromium fires pointer events on disabled buttons
        pressed = true;
        this.pressFeedback(el, true);
        void window.studio.button(id, "hold");
      });
      const release = (): void => {
        if (!pressed) return;
        pressed = false;
        this.pressFeedback(el, false);
        void window.studio.button(id, "release");
      };
      el.addEventListener("pointerup", release);
      el.addEventListener("pointercancel", release);
      el.addEventListener("pointerleave", release); // dragging off the button releases
      // pointerdown's preventDefault doesn't stop the compat mousedown from focusing
      // the button, which would leave a :focus-visible ring after a click.
      el.addEventListener("mousedown", (e) => e.preventDefault());
      this.hits.appendChild(el);
      this.buttonEls.push(el);
    }
  }
}
