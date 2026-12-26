// noVNC ships ESM at core/rfb.js (package exports "./core/rfb.js"), with no
// bundled type declarations. We declare a minimal RFB surface below so the
// renderer typechecks under the bundler resolution config.
// The package's "exports" field maps the root entry to ./core/rfb.js, so we
// import the bare package name (the subpath form is rejected by exports).
import RFB from "@novnc/novnc";
import type { VncEndpoint } from "../main/backend/BackendDriver.js"; // type-only (erased by Vite)
import { fbCoordFromClick } from "./pointerMapping.js";
import { vncProtocols } from "./wsAuth.js";

export interface VncHandle {
  disconnect(): void;
  setTouchEnabled(on: boolean): void;
}

// The private noVNC internals we reach into. `absX/absY` are used ONLY by the
// pointer-event senders (rfb.js `_sendMouse`), so replacing them changes touch
// mapping and nothing else (not rendering, not clipping).
interface RfbInternals {
  _display?: {
    absX(x: number): number;
    absY(y: number): number;
    _viewportLoc?: { w: number; h: number };
  };
  _canvas?: HTMLCanvasElement;
}

/**
 * Replace noVNC's single-scale pointer mapping with per-axis scaling on this
 * RFB's display. Idempotent; safe to call again after a reconnect (which builds
 * a fresh Display). Reads the framebuffer size and the canvas's rendered size at
 * click time, so it tracks live resizes/zoom.
 */
function installPerAxisPointerMapping(rfb: RfbInternals): void {
  const display = rfb._display;
  const canvas = rfb._canvas;
  if (!display || !canvas) return;
  display.absX = (x: number) => {
    const w = canvas.getBoundingClientRect().width;
    const fbW = display._viewportLoc?.w ?? w;
    return fbCoordFromClick(x, w, fbW);
  };
  display.absY = (y: number) => {
    const h = canvas.getBoundingClientRect().height;
    const fbH = display._viewportLoc?.h ?? h;
    return fbCoordFromClick(y, h, fbH);
  };
}

/**
 * Connect noVNC to `ep` inside `container`. `onFirstFrame` runs once, when the RFB
 * handshake completes ("connect": the framebuffer is sized and the first update is
 * on its way); it is a visual cue only, nothing should wait on it.
 */
export function connectVnc(
  container: HTMLElement,
  ep: VncEndpoint,
  touchEnabled: boolean,
  onFirstFrame?: () => void,
): VncHandle {
  const url = `ws://${ep.host}:${ep.port}${ep.wsPath}`;
  const rfb = new RFB(container, url, { wsProtocols: vncProtocols() });
  rfb.viewOnly = !touchEnabled; // only emery/gabbro forward pointer events
  rfb.scaleViewport = true;
  rfb.clipViewport = false;
  // The emulator's VNC server is on localhost, so bandwidth is free and the
  // bottleneck is per-frame encode/decode CPU + latency. Default noVNC leans on
  // Tight+JPEG (tuned for slow links), which spends CPU compressing and adds
  // artifacts on the crisp watch UI. Prefer near-lossless, near-uncompressed:
  // highest quality (9) + no zlib (0) → sharper frames and less CPU on both ends,
  // which keeps interaction feeling responsive. (The frame *cadence* ceiling is
  // qemu's VNC refresh, which this path can't tune.)
  rfb.qualityLevel = 9;
  rfb.compressionLevel = 0;
  rfb.addEventListener("connect", () => {
    console.log("[vnc] connected", url);
    // Touch boards (emery/gabbro) have a tile-padded framebuffer width, so
    // noVNC's single-scale pointer mapping drifts taps vertically. Swap in
    // per-axis mapping — display-independent, so the watch stays centered.
    if (touchEnabled) installPerAxisPointerMapping(rfb as unknown as RfbInternals);
    const first = onFirstFrame;
    onFirstFrame = undefined;
    first?.();
  });
  rfb.addEventListener("disconnect", (e: Event) => {
    const clean = (e as CustomEvent<{ clean?: boolean }>).detail?.clean;
    console.log("[vnc] disconnected", clean);
  });
  return {
    disconnect: () => rfb.disconnect(),
    setTouchEnabled: (on: boolean) => {
      rfb.viewOnly = !on;
      if (on) installPerAxisPointerMapping(rfb as unknown as RfbInternals);
    },
  };
}
