export interface Segmented<T extends string> {
  el: HTMLElement;
  readonly value: T;
  set(v: T): void;
}

export function segmented<T extends string>(opts: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange(v: T): void;
}): Segmented<T> {
  const el = document.createElement("div");
  el.className = "ui-seg";
  el.setAttribute("role", "radiogroup");
  el.setAttribute("aria-label", opts.label);

  const ind = document.createElement("span");
  ind.className = "ui-seg__ind";
  ind.setAttribute("aria-hidden", "true");
  el.append(ind);

  let value = opts.value;
  const radios = opts.options.map((o) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ui-seg__opt";
    b.setAttribute("role", "radio");
    b.textContent = o.label;
    b.addEventListener("click", () => choose(o.value, false));
    el.append(b);
    return b;
  });

  const paint = (): void => {
    opts.options.forEach((o, i) => {
      const on = o.value === value;
      radios[i].setAttribute("aria-checked", String(on));
      radios[i].tabIndex = on ? 0 : -1;
      if (on) {
        ind.style.width = `${radios[i].offsetWidth}px`;
        ind.style.transform = `translateX(${radios[i].offsetLeft}px)`;
      }
    });
  };

  const choose = (v: T, focus: boolean): void => {
    if (v === value) { if (focus) radios[opts.options.findIndex((o) => o.value === v)].focus(); return; }
    value = v;
    paint();
    if (focus) radios[opts.options.findIndex((o) => o.value === v)].focus();
    opts.onChange(v);
  };

  el.addEventListener("keydown", (e) => {
    const n = opts.options.length;
    const cur = opts.options.findIndex((o) => o.value === value);
    let next = -1;
    switch (e.key) {
      case "ArrowRight": case "ArrowDown": next = (cur + 1) % n; break;
      case "ArrowLeft": case "ArrowUp": next = (cur - 1 + n) % n; break;
      case "Home": next = 0; break;
      case "End": next = n - 1; break;
      default: return;
    }
    e.preventDefault();
    choose(opts.options[next].value, true);
  });

  paint();
  // The element is detached at construction (offsets are 0), so re-measure once it is laid out and on every resize.
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => paint());
    ro.observe(el);
    radios.forEach((r) => ro.observe(r));
  }

  return {
    el,
    get value() { return value; },
    set(v: T) { value = v; paint(); },
  };
}
