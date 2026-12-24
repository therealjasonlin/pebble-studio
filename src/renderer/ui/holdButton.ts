import { icon } from "./icons";

const DRAIN_RATE = 4;
const SETTLE_MS = 1800;
const REDUCED_HOLD_MS = 400;

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function holdButton(opts: {
  label: string;
  doneLabel: string;
  holdMs?: number;
  onComplete(): void | Promise<unknown>;
}): { el: HTMLButtonElement } {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "ui-hold";

  const fillEl = document.createElement("span");
  fillEl.className = "ui-hold__fill";
  fillEl.setAttribute("aria-hidden", "true");
  const lab = document.createElement("span");
  lab.className = "ui-hold__label";
  el.append(fillEl, lab);

  type Mode = "idle" | "holding" | "draining" | "busy" | "done";
  let mode: Mode = "idle";
  let fill = 0;
  let last = 0;
  let raf: number | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let ms = opts.holdMs ?? 2000;

  const setFill = (v: number): void => {
    fill = v;
    el.style.setProperty("--fill", String(v));
  };
  const setLabel = (text: string, withCheck = false): void => {
    lab.textContent = "";
    if (withCheck) lab.append(icon("check", { size: 14 }));
    const t = document.createElement("span");
    t.textContent = text;
    lab.append(t);
  };
  const hint = (): string => `Hold for ${ms / 1000} seconds`;

  const stopLoop = (): void => {
    if (raf !== undefined) { cancelAnimationFrame(raf); raf = undefined; }
  };
  const removeGlobal = (): void => window.removeEventListener("blur", cancel);

  const finishDone = (): void => {
    mode = "done";
    el.disabled = false;
    el.removeAttribute("aria-busy");
    el.classList.remove("is-armed");
    el.classList.add("is-done");
    setFill(0);
    setLabel(opts.doneLabel, true);
    settle = setTimeout(() => {
      settle = undefined;
      mode = "idle";
      el.classList.remove("is-done");
      setLabel(opts.label);
    }, SETTLE_MS);
  };

  const clearError = (): void => {
    if (!el.classList.contains("is-error")) return;
    el.classList.remove("is-error");
    setLabel(opts.label);
  };

  const fail = (err: unknown): void => {
    console.error("holdButton: onComplete failed", err);
    mode = "idle";
    setFill(0);
    setLabel(opts.label);
    el.classList.add("is-error");
    lab.prepend(icon("warn", { size: 14 }));
    settle = setTimeout(() => { settle = undefined; clearError(); }, SETTLE_MS);
  };

  const complete = (): void => {
    stopLoop();
    removeGlobal();
    el.classList.remove("is-armed");
    setFill(1);
    mode = "busy";
    let r: void | Promise<unknown>;
    try { r = opts.onComplete(); } catch (err) { fail(err); return; }
    if (r && typeof (r as Promise<unknown>).then === "function") {
      el.disabled = true;
      el.setAttribute("aria-busy", "true");
      (r as Promise<unknown>).then(finishDone, (err) => {
        el.disabled = false;
        el.removeAttribute("aria-busy");
        fail(err);
      });
    } else {
      finishDone();
    }
  };

  const abort = (): void => {
    stopLoop();
    removeGlobal();
    mode = "idle";
    el.classList.remove("is-armed");
    setFill(0);
    setLabel(opts.label);
  };

  const tick = (): void => {
    raf = undefined;
    if (!el.isConnected || el.disabled) { abort(); return; }
    const now = performance.now();
    const dt = now - last;
    last = now;
    if (mode === "holding") {
      const next = fill + dt / ms;
      if (next >= 1 - 1e-9) { complete(); return; }
      setFill(next);
    } else if (mode === "draining") {
      const next = fill - (dt / ms) * DRAIN_RATE;
      if (next <= 0) {
        setFill(0);
        mode = "idle";
        // Say how long to hold, then settle back to the action name (also the
        // accessible name) once the button has stayed idle.
        setLabel(hint());
        settle = setTimeout(() => {
          settle = undefined;
          if (mode === "idle") setLabel(opts.label);
        }, SETTLE_MS);
        return;
      }
      setFill(next);
    } else {
      return;
    }
    raf = requestAnimationFrame(tick);
  };

  function start(): void {
    if (mode !== "idle" && mode !== "draining") return;
    if (settle !== undefined) { clearTimeout(settle); settle = undefined; }
    clearError();
    ms = reducedMotion() ? REDUCED_HOLD_MS : (opts.holdMs ?? 2000);
    stopLoop();
    mode = "holding";
    el.classList.add("is-armed");
    last = performance.now();
    window.addEventListener("blur", cancel);
    raf = requestAnimationFrame(tick);
  }

  function cancel(): void {
    if (mode !== "holding") return;
    removeGlobal();
    stopLoop();
    mode = "draining";
    el.classList.remove("is-armed");
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  el.addEventListener("pointerdown", (e) => { if (e.button === 0) start(); });
  for (const ev of ["pointerup", "pointerleave", "pointercancel"]) el.addEventListener(ev, cancel);
  el.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); start(); }
    else if (e.key === " " || e.key === "Enter") e.preventDefault();
  });
  el.addEventListener("keyup", (e) => { if (e.key === " " || e.key === "Enter") cancel(); });
  el.addEventListener("blur", cancel);
  el.addEventListener("click", (e) => e.preventDefault());

  setFill(0);
  setLabel(opts.label);
  return { el };
}
