/**
 * Collapsible Settings sections. The section's title becomes a real <button>
 * (aria-expanded / aria-controls) with a rotating chevron; everything else in
 * the section moves into a body that is hidden when collapsed. The open state is
 * stored per section id in localStorage; only keyboard and sdk start collapsed.
 */
import { reducedMotion } from "./motion.js";
import { icon } from "./icons.js";

export const DISCLOSURE_KEY_PREFIX = "pebble-studio:section-open:";
export const DEFAULT_COLLAPSED: ReadonlySet<string> = new Set(["keyboard", "sdk"]);

let uid = 0;

export function makeDisclosure(
  section: HTMLElement,
  id: string,
  storage: Storage = localStorage,
): { setOpen(open: boolean): void; isOpen(): boolean } {
  const key = DISCLOSURE_KEY_PREFIX + id;
  const read = (): boolean => {
    let v: string | null = null;
    try { v = storage.getItem(key); } catch { /* storage unavailable */ }
    if (v === "true") return true;
    if (v === "false") return false;
    return !DEFAULT_COLLAPSED.has(id);
  };

  const title = section.querySelector<HTMLElement>(".settings-section-title");
  // The header is whichever direct child of the section holds the title.
  let header: HTMLElement | null = title;
  while (header && header.parentElement !== section) header = header.parentElement;

  const body = document.createElement("div");
  body.className = "settings-section-body";
  body.id = `settings-body-${id}-${++uid}`;
  for (const child of [...section.childNodes]) {
    if (child !== header) body.appendChild(child);
  }
  section.appendChild(body);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "disclosure-toggle";
  btn.setAttribute("aria-controls", body.id);
  const chevron = document.createElement("span");
  chevron.className = "disclosure-chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.appendChild(icon("chev", { size: 14 }));
  const label = document.createElement("span");
  label.className = "disclosure-label";
  label.textContent = title?.textContent ?? id;
  btn.append(chevron, label);
  if (title) title.replaceChildren(btn);
  else section.insertBefore(btn, body);

  let open = read();
  const apply = (): void => {
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    body.hidden = !open;
    section.classList.toggle("settings-section--collapsed", !open);
    chevron.style.transform = open ? "rotate(90deg)" : "rotate(0deg)";
  };
  if (reducedMotion()) chevron.style.transition = "none";
  const setOpen = (next: boolean): void => {
    open = next;
    try { storage.setItem(key, String(next)); } catch { /* ignore */ }
    apply();
  };
  // A <button> already toggles on Enter/Space via its click event.
  btn.addEventListener("click", () => setOpen(!open));
  apply();
  return { setOpen, isOpen: () => open };
}
