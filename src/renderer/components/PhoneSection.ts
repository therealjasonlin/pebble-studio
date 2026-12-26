// Emulator tab: Real phone section (v3.5.0). Connects your own Android phone to the
// emulator over USB (adb reverse + the Pebble app's debug receiver). While it is
// connected, Studio's built-in phone is paused (main refuses those features).
// All status text is set with textContent, never innerHTML.
import { UNAUTHORIZED, type PhoneLinkStatus } from "../../shared/phone.js";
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
  if (s.devices?.some((d) => d.state === "device" || d.state === "unauthorized")) return "Choose a phone:";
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
  /** An IPC call is in flight: every action is disabled until it settles (no double connect). */
  let busy = false;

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
    if (busy) return;
    busy = true;
    render();
    let next: PhoneLinkStatus | null = null;
    let err: string | null = null;
    try { next = await call(); }
    catch (e) { err = e instanceof Error ? e.message : String(e); }
    busy = false;
    if (disposed) return;
    if (next) apply(next);
    else { localError = err; render(); }
  }
  const act = (b: { el: HTMLButtonElement }): HTMLButtonElement => { b.el.disabled = busy; return b.el; };

  function render(): void {
    body.textContent = "";
    body.append(h("p", "settings-row-desc type-caption",
      "Connect your own phone to the emulator, so you can install watchfaces from the Pebble app."));

    const active = status.state === "waiting" || status.state === "connected";
    const row = h("div", "settings-row");
    row.append(active
      ? act(button({ label: "Disconnect", variant: "primary", onClick: () => { void run(() => api.phoneDisconnect()); } }))
      : act(button({ label: "Connect Android phone (USB)", variant: "primary", onClick: () => { void run(() => api.phoneConnectUsb()); } })));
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
      links.append(a, act(button({ label: "Choose adb…", variant: "quiet", onClick: () => { void run(() => api.phonePickAdb()); } })));
      body.append(links);
    }

    const listed = (status.devices ?? []).filter((d) => d.state === "device" || d.state === "unauthorized");
    if (listed.length > 0) {
      const list = h("div", "phone-devices");
      for (const d of listed) {
        const label = d.model ? `${d.model} (${d.serial})` : d.serial;
        const item = h("div", "phone-device");
        const b = act(button({ label, onClick: () => { void run(() => api.phoneConnectUsb(d.serial)); } }));
        if (d.state === "unauthorized") {
          // Listed so the user knows it was seen, but it can't be picked until they accept the prompt.
          b.disabled = true;
          item.append(b, h("span", "settings-row-desc type-caption", UNAUTHORIZED));
        } else item.append(b);
        list.append(item);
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
