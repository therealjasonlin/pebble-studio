export interface ScrubNumber {
  el: HTMLElement;
  readonly value: number;
  set(v: number): void;
}

export function scrubNumber(opts: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  pxPerStep?: number;
  format(v: number): string;
  onChange(v: number): void;
}): ScrubNumber {
  const { min, max, step } = opts;
  const pxPerStep = opts.pxPerStep ?? 6;

  const el = document.createElement("div");
  el.className = "ui-scrub";
  const lab = document.createElement("span");
  lab.className = "ui-scrub__label";
  lab.textContent = opts.label;

  const h = document.createElement("span");
  h.className = "ui-scrub__value";
  h.tabIndex = 0;
  h.setAttribute("role", "slider");
  h.setAttribute("aria-label", opts.label);
  h.setAttribute("aria-valuemin", String(min));
  h.setAttribute("aria-valuemax", String(max));
  el.append(lab, h);

  const snap = (v: number): number => {
    let s = Math.round((Math.min(max, Math.max(min, v)) - min) / step) * step + min;
    if (s > max) s -= step; // max is not on the step grid: stay on the grid
    return Number(s.toFixed(10));
  };

  let value = snap(opts.value);
  const paint = (): void => {
    const text = opts.format(value);
    h.textContent = text;
    h.setAttribute("aria-valuenow", String(value));
    h.setAttribute("aria-valuetext", text);
  };

  let dragging = false;
  let startX = 0;
  let startValue = 0;

  h.addEventListener("pointerdown", (e) => {
    dragging = true;
    startX = e.clientX;
    startValue = value;
    h.classList.add("is-active");
    try { h.setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
  });
  h.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    value = snap(startValue + Math.round((e.clientX - startX) / pxPerStep) * step);
    paint();
  });
  const end = (): void => {
    if (!dragging) return;
    dragging = false;
    h.classList.remove("is-active");
    if (value !== startValue) opts.onChange(value);
  };
  h.addEventListener("pointerup", end);
  h.addEventListener("pointercancel", end);

  h.addEventListener("keydown", (e) => {
    let next: number;
    switch (e.key) {
      case "ArrowUp": case "ArrowRight": next = value + step; break;
      case "ArrowDown": case "ArrowLeft": next = value - step; break;
      case "PageUp": next = value + step * 10; break;
      case "PageDown": next = value - step * 10; break;
      case "Home": next = min; break;
      case "End": next = max; break;
      default: return;
    }
    e.preventDefault();
    next = snap(next);
    if (next === value) return;
    value = next;
    paint();
    opts.onChange(value);
  });

  paint();

  return {
    el,
    get value() { return value; },
    set(v: number) { value = snap(v); paint(); },
  };
}
