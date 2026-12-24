import { icon, type IconName } from "./icons";

export type ButtonState = "rest" | "working" | "done" | "error";

export interface UiButton {
  el: HTMLButtonElement;
  setState(s: ButtonState, label?: string): void;
  readonly state: ButtonState;
}

const SETTLE_MS = 1800;

export function button(opts: {
  label: string;
  variant?: "default" | "primary" | "quiet" | "danger";
  icon?: IconName;
  doneLabel?: string;
  onClick?: () => void | Promise<unknown>;
}): UiButton {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "ui-btn";
  if (opts.variant && opts.variant !== "default") el.classList.add(`ui-btn--${opts.variant}`);

  let state: ButtonState = "rest";
  let settle: ReturnType<typeof setTimeout> | undefined;

  const render = (label: string): void => {
    el.textContent = "";
    if (state === "working") {
      const sp = document.createElement("span");
      sp.className = "ui-btn__spinner";
      sp.setAttribute("aria-hidden", "true");
      el.append(sp);
    } else if (state === "done") {
      el.append(icon("check", { size: 16 }));
    } else if (opts.icon) {
      el.append(icon(opts.icon, { size: 16 }));
    }
    const t = document.createElement("span");
    t.textContent = label;
    el.append(t);
  };

  const setState = (s: ButtonState, label?: string): void => {
    if (settle !== undefined) { clearTimeout(settle); settle = undefined; }
    if (s !== "rest" && state === "rest") {
      el.style.width = `${el.getBoundingClientRect().width}px`; // lock width so the label swap doesn't reflow
    }
    state = s;
    el.classList.toggle("is-working", s === "working");
    el.classList.toggle("is-done", s === "done");
    el.classList.toggle("is-error", s === "error");
    el.disabled = s === "working";
    if (s === "working") el.setAttribute("aria-busy", "true"); else el.removeAttribute("aria-busy");
    render(label ?? (s === "done" ? (opts.doneLabel ?? opts.label) : opts.label));
    if (s === "rest") {
      el.style.width = "";
    } else if (s === "done" || s === "error") {
      settle = setTimeout(() => { settle = undefined; setState("rest"); }, SETTLE_MS);
    }
  };

  render(opts.label);

  el.addEventListener("click", () => {
    if (state !== "rest" || !opts.onClick) return;
    const r = opts.onClick();
    if (r && typeof (r as Promise<unknown>).then === "function") {
      setState("working");
      (r as Promise<unknown>).then(() => setState("done"), () => setState("error"));
    }
  });

  return {
    el,
    setState,
    get state() { return state; },
  };
}
