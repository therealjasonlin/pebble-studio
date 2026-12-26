// Emulator tab: Microphone section. Picks what the emulated watch hears (your PC
// mic, a tone, a WAV file or noise) and lists which apps may use the mic.
//
// Privacy: the level meter reads the PC mic through getUserMedia + an AnalyserNode
// and keeps only a number. It never records or stores audio. Every track is stopped
// whenever the backend status is not "running a live source", on board change and
// on dispose. The banner and Stop button are driven by backend status only.
import type { MicPermission, MicPermissionRow, MicSource, MicStatus } from "../../shared/phone.js";
import { boardHasMic } from "../../shared/phone.js";
import { segmented } from "../ui/segmented.js";
import { switchControl } from "../ui/switchControl.js";
import { button } from "../ui/button.js";
import { scrubNumber } from "../ui/scrubNumber.js";

/** The slice of the preload bridge this section uses. */
export interface MicApi {
  micStart(src: MicSource): Promise<MicStatus>;
  micStop(): Promise<MicStatus>;
  micStatus(): Promise<MicStatus>;
  onMicStatus(cb: (s: MicStatus) => void): () => void;
  micPickWav(): Promise<string | null>;
  micPermissions(): Promise<MicPermissionRow[]>;
  micSetPermission(uuid: string, p: MicPermission): Promise<void>;
}

export interface MicSection {
  el: HTMLElement;
  onBoardChange(board: string | null): void;
  dispose(): void;
}

type Kind = "live" | "tone" | "file" | "noise";

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createMicSection(api: MicApi, getBoard: () => string | null): MicSection {
  const el = h("section", "settings-section");
  el.append(h("h3", "settings-section-title type-body-strong", "Microphone"));
  const body = h("div", "mic-body");
  el.append(body);

  let disposed = false;
  let hasMic = boardHasMic(getBoard());
  let status: MicStatus = { running: false, source: null };
  let kind: Kind = "live";
  let hz = 440;
  let volume = 50;
  let loop = false;
  let wavPath: string | null = null;
  let confirming = false;
  let localError: string | null = null;

  // ---- level meter (level only; nothing is recorded) ----
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let meterGen = 0;
  let meterFill: HTMLElement | null = null;

  function stopMeter(): void {
    meterGen++;
    if (timer !== undefined) { clearInterval(timer); timer = undefined; }
    if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
    if (ctx) { void ctx.close().catch(() => {}); ctx = null; }
    if (meterFill) meterFill.style.width = "0%";
  }

  async function startMeter(): Promise<void> {
    if (stream || !hasMic) return;
    const gen = ++meterGen;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (gen !== meterGen || disposed || !isLive(status)) { for (const t of s.getTracks()) t.stop(); return; }
      stream = s;
      const c = new AudioContext();
      ctx = c;
      const an = c.createAnalyser();
      an.fftSize = 512;
      c.createMediaStreamSource(s).connect(an);
      const buf = new Uint8Array(an.fftSize);
      timer = setInterval(() => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) { const d = (v - 128) / 128; sum += d * d; }
        const rms = Math.sqrt(sum / buf.length);
        if (meterFill) meterFill.style.width = `${Math.min(100, Math.round(rms * 300))}%`;
      }, 80);
    } catch {
      /* the meter is optional; the banner still shows */
    }
  }

  const isLive = (s: MicStatus): boolean => s.running && s.source?.kind === "live";

  function applyStatus(s: MicStatus): void {
    status = s;
    confirming = false;
    if (s.error !== undefined) localError = null;
    if (!isLive(s)) stopMeter();
    render();
    if (isLive(s)) void startMeter();
  }

  function sourceFor(): MicSource | null {
    if (kind === "live") return { kind: "live" };
    if (kind === "tone") return { kind: "tone", hz, volume };
    if (kind === "noise") return { kind: "noise", volume };
    return wavPath ? { kind: "file", path: wavPath, loop } : null;
  }

  async function start(): Promise<void> {
    const src = sourceFor();
    if (!src) { localError = "Choose a WAV file first."; render(); return; }
    localError = null;
    try { applyStatus(await api.micStart(src)); }
    catch (e) { localError = e instanceof Error ? e.message : String(e); render(); }
  }

  async function stop(): Promise<void> {
    try { applyStatus(await api.micStop()); }
    catch (e) { localError = e instanceof Error ? e.message : String(e); render(); }
  }

  // ---- app access ----
  let rows: MicPermissionRow[] = [];
  async function loadRows(): Promise<void> {
    try { rows = await api.micPermissions(); } catch { rows = []; }
    if (!disposed) render();
  }
  async function setPerm(uuid: string, p: MicPermission): Promise<void> {
    try { await api.micSetPermission(uuid, p); } catch { /* reload below shows the truth */ }
    await loadRows();
  }

  function render(): void {
    body.textContent = "";
    meterFill = null;
    if (!hasMic) {
      body.append(h("p", "settings-row-desc type-caption", "The microphone is on Time 2, Round 2 and Pebble 2 Duo."));
      return;
    }

    const running = status.running;
    const seg = segmented<Kind>({
      label: "Microphone source",
      options: [
        { value: "live", label: "PC mic" },
        { value: "tone", label: "Tone" },
        { value: "file", label: "WAV file" },
        { value: "noise", label: "Noise" },
      ],
      value: kind,
      onChange: (v) => { kind = v; confirming = false; render(); },
    });
    body.append(seg.el);
    body.append(h("p", "settings-row-desc type-caption", "Sound goes to the emulator only, never anywhere else."));

    if (kind === "tone") {
      body.append(scrubNumber({
        label: "Pitch", value: hz, min: 50, max: 4000, step: 10,
        format: (v) => `${v} Hz`, onChange: (v) => { hz = v; },
      }).el);
    }
    if (kind === "tone" || kind === "noise") {
      body.append(scrubNumber({
        label: "Volume", value: volume, min: 0, max: 100, step: 1,
        format: (v) => `${v}%`, onChange: (v) => { volume = v; },
      }).el);
    }
    if (kind === "file") {
      const row = h("div", "settings-row");
      const name = h("span", "settings-row-desc type-caption", wavPath ? wavPath.split(/[\\/]/).pop()! : "No file chosen");
      row.append(button({
        label: "Choose file",
        onClick: async () => {
          try {
            const p = await api.micPickWav();
            if (p) { wavPath = p; localError = null; render(); }
          } catch (e) { localError = e instanceof Error ? e.message : String(e); render(); }
        },
      }).el, name);
      body.append(row, switchControl({ label: "Loop", checked: loop, onChange: (on) => { loop = on; } }).el);
    }

    if (isLive(status)) {
      const banner = h("div", "mic-banner");
      banner.setAttribute("role", "status");
      banner.append(h("span", "mic-banner-text type-body-strong", "Listening to your microphone"));
      const meter = h("div", "mic-meter");
      meter.setAttribute("aria-hidden", "true");
      meterFill = h("div", "mic-meter-fill");
      meter.append(meterFill);
      banner.append(meter, button({ label: "Stop", variant: "danger", onClick: stop }).el);
      body.append(banner);
    } else if (running) {
      body.append(button({ label: "Stop", variant: "danger", onClick: stop }).el);
    } else if (kind === "live" && confirming) {
      const note = h("p", "settings-row-desc type-caption", "Your PC microphone will be sent to the emulated watch.");
      const row = h("div", "settings-row");
      row.append(
        button({ label: "Confirm start", variant: "primary", onClick: start }).el,
        button({ label: "Cancel", variant: "quiet", onClick: () => { confirming = false; render(); } }).el,
      );
      body.append(note, row);
    } else {
      body.append(button({
        label: "Start", variant: "primary",
        onClick: () => { if (kind === "live") { confirming = true; render(); } else return start(); },
      }).el);
    }

    const err = status.error ?? localError;
    if (err) {
      const p = h("p", "settings-row-desc type-caption mic-error");
      p.setAttribute("role", "alert");
      p.textContent = err;
      body.append(p);
    }

    // App access
    body.append(h("h4", "settings-subtitle type-body-strong", "App access"));
    if (rows.length === 0) {
      body.append(h("p", "settings-row-desc type-caption", "No installed apps ask for the microphone."));
    }
    for (const r of rows) {
      const row = h("div", "settings-row mic-perm-row");
      row.append(
        switchControl({
          label: r.name, checked: r.permission !== "deny", onWord: "Allowed", offWord: "Denied",
          onChange: (on) => { void setPerm(r.uuid, on ? "grant" : "deny"); },
        }).el,
        button({ label: "Reset to default", variant: "quiet", onClick: () => setPerm(r.uuid, "default") }).el,
      );
      body.append(row);
    }
  }

  const unsub = api.onMicStatus((s) => { if (!disposed) applyStatus(s); });
  render();
  void api.micStatus().then((s) => { if (!disposed) applyStatus(s); }).catch(() => {});
  void loadRows();

  return {
    el,
    onBoardChange(board) {
      hasMic = boardHasMic(board);
      stopMeter();
      confirming = false;
      render();
      if (hasMic) { void api.micStatus().then((s) => { if (!disposed) applyStatus(s); }).catch(() => {}); void loadRows(); }
    },
    dispose() {
      disposed = true;
      stopMeter();
      unsub();
    },
  };
}
