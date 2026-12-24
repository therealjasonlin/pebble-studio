import { icon, type IconName } from "./icons";
import { attachTooltip } from "./tooltip";

export function iconButton(opts: {
  icon: IconName;
  label: string;
  shortcut?: string;
  tone?: "default" | "danger";
  onClick?: () => void;
}): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "ui-icon-btn";
  if (opts.tone === "danger") el.classList.add("ui-icon-btn--danger");
  el.setAttribute("aria-label", opts.label);
  el.append(icon(opts.icon, { size: 16 }));
  if (opts.onClick) el.addEventListener("click", opts.onClick);
  attachTooltip(el, opts.label, opts.shortcut);
  return el;
}
