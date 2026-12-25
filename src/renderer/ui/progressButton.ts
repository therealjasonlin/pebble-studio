import { icon } from "./icons";

export interface ProgressButton {
  el: HTMLElement;
  setProgress(pct: number, step?: string): void;
  done(): void;
  fail(message: string): void;
  reset(): void;
}

export function progressButton(opts: { label: string; doneLabel: string; progressLabel?: string }): ProgressButton {
  const progressLabel = opts.progressLabel ?? "Installing";
  const el = document.createElement("div");
  el.className = "ui-prog";

  const face = document.createElement("button");
  face.type = "button";
  face.className = "ui-prog__face";
  const bar = document.createElement("span");
  bar.className = "ui-prog__bar";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", "0");
  bar.setAttribute("aria-label", opts.label);
  const lab = document.createElement("span");
  lab.className = "ui-prog__label";
  face.append(bar, lab);

  const step = document.createElement("div");
  step.className = "ui-prog__step";
  el.append(face, step);

  let locked = false;
  let pct = 0;

  let shown: [string, boolean] = [opts.label, false];
  const setLabel = (text: string, withCheck = false): void => {
    shown = [text, withCheck];
    lab.textContent = "";
    if (withCheck) lab.append(icon("check", { size: 16 }));
    const t = document.createElement("span");
    t.textContent = text;
    lab.append(t);
  };
  const setBar = (v: number): void => {
    pct = v;
    bar.style.transform = `scaleX(${v / 100})`;
    bar.setAttribute("aria-valuenow", String(v));
  };

  // Lock the width to the widest state so progress text never reflows the layout.
  // Needs layout, so when created detached it retries after the element is attached.
  const lock = (): boolean => {
    if (locked) return true;
    if (!el.isConnected) return false;
    const [keepText, keepCheck] = shown;
    let widest = 0;
    for (const [text, check] of [[opts.label, false], [`${progressLabel} 100%`, false], [opts.doneLabel, true]] as const) {
      setLabel(text, check);
      widest = Math.max(widest, face.getBoundingClientRect().width);
    }
    setLabel(keepText, keepCheck);
    if (widest > 0) { face.style.minWidth = `${Math.ceil(widest)}px`; locked = true; }
    return locked;
  };
  const lockWhenAttached = (tries = 0): void => {
    if (lock() || tries > 600 || typeof requestAnimationFrame !== "function") return;
    requestAnimationFrame(() => lockWhenAttached(tries + 1));
  };

  const clearStates = (): void => {
    face.classList.remove("is-busy", "is-done", "is-error");
    step.classList.remove("is-error", "is-done");
  };

  setLabel(opts.label);
  lockWhenAttached();

  return {
    el,
    setProgress(p, s) {
      lock();
      const v = Math.round(Math.min(100, Math.max(0, p)));
      clearStates();
      face.classList.add("is-busy");
      face.setAttribute("aria-busy", "true");
      setBar(v);
      setLabel(`${progressLabel} ${v}%`);
      step.textContent = s ?? step.textContent;
    },
    done() {
      clearStates();
      face.classList.add("is-done");
      face.removeAttribute("aria-busy");
      setBar(0);
      setLabel(opts.doneLabel, true);
      step.textContent = "";
    },
    fail(message) {
      clearStates();
      face.classList.add("is-error");
      face.removeAttribute("aria-busy");
      setBar(0);
      setLabel(opts.label);
      step.classList.add("is-error");
      step.textContent = message;
    },
    reset() {
      clearStates();
      face.removeAttribute("aria-busy");
      setBar(0);
      setLabel(opts.label);
      step.textContent = "";
    },
  };
}
