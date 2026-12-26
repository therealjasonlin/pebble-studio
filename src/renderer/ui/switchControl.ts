import { icon } from "./icons";

export interface SwitchControl {
  el: HTMLElement;
  readonly checked: boolean;
  set(on: boolean): void;
}

export function switchControl(opts: {
  label: string;
  checked: boolean;
  /** Words shown beside the track (default "On" / "Off"). */
  onWord?: string;
  offWord?: string;
  onChange(on: boolean): void;
}): SwitchControl {
  const el = document.createElement("div");
  el.className = "ui-switch";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ui-switch__btn";
  btn.setAttribute("role", "switch");

  const text = document.createElement("span");
  text.className = "ui-switch__label";
  text.textContent = opts.label;

  const word = document.createElement("span");
  word.className = "ui-switch__word";
  word.setAttribute("aria-hidden", "true");

  const track = document.createElement("span");
  track.className = "ui-switch__track";
  track.setAttribute("aria-hidden", "true");
  const thumb = document.createElement("span");
  thumb.className = "ui-switch__thumb";
  thumb.append(icon("check", { size: 12 }));
  track.append(thumb);

  const right = document.createElement("span");
  right.className = "ui-switch__right";
  right.append(word, track);
  btn.append(text, right);
  el.append(btn);

  let checked = opts.checked;
  const paint = (): void => {
    btn.setAttribute("aria-checked", String(checked));
    el.classList.toggle("is-on", checked);
    word.textContent = checked ? (opts.onWord ?? "On") : (opts.offWord ?? "Off");
  };

  btn.addEventListener("click", () => {
    checked = !checked;
    paint();
    opts.onChange(checked);
  });

  paint();

  return {
    el,
    get checked() { return checked; },
    set(on: boolean) { checked = on; paint(); },
  };
}
