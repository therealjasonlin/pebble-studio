import { CHANGELOG, type ChangelogEntry } from "../../shared/changelog.js";
import { logoMark } from "../ui/logo.js";
import { iconButton } from "../ui/iconButton.js";

/** Pure: flatten changelog entries into render-ready sections (testable). */
export function renderChangelogSections(
  entries: ChangelogEntry[],
): { version: string; date: string; bullets: string[] }[] {
  return entries.map((e) => ({ version: e.version, date: e.date, bullets: e.changes }));
}

/**
 * In-app "What's New / Changelog" modal. Built lazily; opened from the Help menu.
 * Reuses theme tokens. Close via the close button, backdrop click, or Esc.
 */
export interface ChangelogSdkInfo {
  version: string;
  source: "custom" | "bundled";
  fullLauncher: boolean;
}

export class ChangelogModal {
  private overlay: HTMLElement | null = null;
  private onKey: ((e: KeyboardEvent) => void) | null = null;
  /** The element focused before the dialog opened, restored on close. */
  private prevFocus: HTMLElement | null = null;

  constructor(
    private readonly version: () => Promise<string>,
    /** Optional: the active Pebble SDK, shown beneath the app version. Re-queried
     * each open, so it reflects the latest upload/reset. */
    private readonly sdkInfo?: () => Promise<ChangelogSdkInfo>,
  ) {}

  async open(): Promise<void> {
    if (this.overlay) return;
    const v = await this.version().catch(() => "");
    const sdk = this.sdkInfo ? await this.sdkInfo().catch(() => null) : null;
    const sdkLine = sdk
      ? `<div class="cl-sdk type-caption">SDK ${escapeHtml(sdk.version)}, ${sdk.source === "custom" ? "custom" : "bundled"}</div>`
      : "";
    const overlay = document.createElement("div");
    overlay.className = "cl-overlay";
    overlay.innerHTML = `
      <div class="cl-card" role="dialog" aria-modal="true" aria-label="What's New">
        <div class="cl-head">
          <span class="brand-mark" aria-hidden="true"></span>
          <div class="cl-title">
            <div class="type-body-strong">Pebble Studio</div>
            <div class="cl-version">v${escapeHtml(v)}</div>
            ${sdkLine}
          </div>
          <span class="cl-close-slot"></span>
        </div>
        <div class="cl-body"></div>
      </div>`;
    overlay.querySelector(".brand-mark")!.append(logoMark(22));
    const body = overlay.querySelector(".cl-body")!;
    for (const s of renderChangelogSections(CHANGELOG)) {
      const sec = document.createElement("div");
      sec.className = "cl-entry";
      const ul = s.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("");
      sec.innerHTML = `<div class="cl-entry-head"><span class="cl-ev">v${escapeHtml(s.version)}</span>` +
        `<span class="cl-ed type-caption">${escapeHtml(s.date)}</span></div><ul>${ul}</ul>`;
      body.appendChild(sec);
    }
    const close = (): void => this.close();
    const closeBtn = iconButton({ icon: "close", label: "Close", onClick: close });
    closeBtn.classList.add("cl-close");
    overlay.querySelector(".cl-close-slot")!.replaceWith(closeBtn);
    overlay.addEventListener("mousedown", (e) => { if (e.target === overlay) close(); });
    this.onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") { close(); return; }
      // Focus trap: the close button is the only focusable control in the dialog,
      // so keep focus on it — Tab must not reach the UI behind the overlay.
      if (e.key === "Tab") { e.preventDefault(); closeBtn.focus(); }
    };
    document.addEventListener("keydown", this.onKey);
    // Remember what had focus so it can be restored on close, then move focus into
    // the dialog (accessible: the modal, not the page behind it, is now active).
    this.prevFocus = document.activeElement as HTMLElement | null;
    document.body.appendChild(overlay);
    this.overlay = overlay;
    closeBtn.focus();
  }

  close(): void {
    if (this.onKey) { document.removeEventListener("keydown", this.onKey); this.onKey = null; }
    this.overlay?.remove();
    this.overlay = null;
    // Restore focus to whatever triggered the dialog (if it's still in the DOM).
    if (this.prevFocus && this.prevFocus.isConnected) this.prevFocus.focus();
    this.prevFocus = null;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string
  ));
}
