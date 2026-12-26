// Emulator tab: Real phone section (v3.5.0). Connects your own Android phone to the
// emulator over USB (adb reverse + the Pebble app's debug receiver). While it is
// connected, Studio's built-in phone is paused (main refuses those features).
// All status text is set with textContent, never innerHTML.
import type { PhoneLinkStatus } from "../../shared/phone.js";
import { button } from "../ui/button.js";

/** The slice of the preload bridge this section uses. */
export interface PhoneApi {
  phoneStatus(): Promise<PhoneLinkStatus>;
  phoneConnectUsb(serial?: string): Promise<PhoneLinkStatus>;
  phoneDisconnect(): Promise<PhoneLinkStatus>;
  phonePickAdb(): Promise<PhoneLinkStatus>;
  onPhoneStatus(cb: (s: PhoneLinkStatus) => void): () => void;
}

export interface PhoneSection { el: HTMLElement; dispose(): void }

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function statusLine(s: PhoneLinkStatus): string {
  if (s.state === "waiting") return "Waiting for the phone…";
  if (s.state === "connected") return `Connected: ${s.label ?? "phone"} (USB)`;
  if (s.state === "error") return s.message ?? "";
  return "";
}

export function createPhoneSection(api: PhoneApi): PhoneSection {
  const el = h("section", "settings-section");
  el.append(h("h3", "settings-section-title type-body-strong", "Real phone"));
  const body = h("div", "mic-body phone-body");
  el.append(body);

  let disposed = false;
  let status: PhoneLinkStatus = { state: "idle" };
  let localError: string | null = null;

  function apply(s: PhoneLinkStatus | null | undefined): void {
    if (disposed || !s) return;
    const wasConnected = status.state === "connected";
    status = s;
    localError = null;
    render();
    // The phone may have installed or removed apps: let the library refresh.
    if (wasConnected && s.state !== "connected") window.dispatchEvent(new Event("pebble-studio:apps-changed"));
  }

  async function run(call: () => Promise<PhoneLinkStatus>): Promise<void> {
    try { apply(await call()); }
    catch (e) { if (!disposed) { localError = e instanceof Error ? e.message : String(e); render(); } }
  }

  function render(): void {
    body.textContent = "";
    body.append(h("p", "settings-row-desc type-caption",
      "Connect your own phone to the emulator, so you can install watchfaces from the Pebble app."));

    const active = status.state === "waiting" || status.state === "connected";
    const row = h("div", "settings-row");
    row.append(active
      ? button({ label: "Disconnect", variant: "primary", onClick: () => run(() => api.phoneDisconnect()) }).el
      : button({ label: "Connect Android phone (USB)", variant: "primary", onClick: () => run(() => api.phoneConnectUsb()) }).el);
    body.append(row);

    const line = statusLine(status);
    const st = h("p", `settings-row-desc type-caption phone-status${status.state === "error" ? " mic-error" : ""}`, line);
    st.setAttribute("role", status.state === "error" ? "alert" : "status");
    body.append(st);

    if (status.link) {
      const links = h("div", "settings-row phone-adb");
      // Opens in the system browser: main's window-open handler allows exactly this URL.
      const a = h("a", "phone-link", "Get platform-tools");
      a.href = status.link;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      links.append(a, button({ label: "Choose adb…", variant: "quiet", onClick: () => run(() => api.phonePickAdb()) }).el);
      body.append(links);
    }

    const ready = (status.devices ?? []).filter((d) => d.state === "device");
    if (ready.length > 0) {
      const list = h("div", "phone-devices");
      for (const d of ready) {
        const label = d.model ? `${d.model} (${d.serial})` : d.serial;
        list.append(button({ label, onClick: () => run(() => api.phoneConnectUsb(d.serial)) }).el);
      }
      body.append(list);
    }

    if (localError) {
      const p = h("p", "settings-row-desc type-caption mic-error", localError);
      p.setAttribute("role", "alert");
      body.append(p);
    }
  }

  const unsub = api.onPhoneStatus((s) => apply(s));
  render();
  void api.phoneStatus().then(apply).catch(() => {});

  return {
    el,
    dispose() { disposed = true; unsub(); },
  };
}
