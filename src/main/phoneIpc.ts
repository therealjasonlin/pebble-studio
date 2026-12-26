/**
 * phoneIpc.ts — the IPC-surface layer for the v3.5.0 real-phone link. Electron-free
 * (like langIpc.ts): the PhoneLink, the adb file picker and the prefs write are
 * injected, so the policy here (serial validation, picker flow, the feature pause
 * guard) is unit-testable. `ipc.ts` registers each handler on `ipcMain`.
 */
import { win32 } from "node:path";
import type { PhoneLinkStatus } from "../shared/phone.js";
import { PHONE_PAUSED, type PhoneLink } from "./backend/phoneLink.js";

/** An adb serial: USB serials, `emulator-5554`, `host:port` for adb-over-wifi. */
const SERIAL_RE = /^[\w.:-]{1,64}$/;

export interface PhoneIpcDeps {
  link: Pick<PhoneLink, "status" | "connectUsb" | "disconnect">;
  /** Open a file dialog filtered to adb.exe; resolves the chosen path, or null on cancel. */
  pickAdb(): Promise<string | null>;
  setAdbPath(p: string): void;
}

export interface PhoneHandlers {
  status(): PhoneLinkStatus;
  connectUsb(serial: unknown): Promise<PhoneLinkStatus>;
  disconnect(): Promise<PhoneLinkStatus>;
  pickAdb(): Promise<PhoneLinkStatus>;
}

export function makePhoneHandlers(deps: PhoneIpcDeps): PhoneHandlers {
  return {
    status: () => deps.link.status(),
    async connectUsb(serial) {
      if (serial !== undefined && serial !== null && (typeof serial !== "string" || !SERIAL_RE.test(serial))) {
        throw new Error("invalid phone:connectUsb arguments");
      }
      return deps.link.connectUsb(typeof serial === "string" ? serial : undefined);
    },
    disconnect: () => deps.link.disconnect(),
    async pickAdb() {
      const p = await deps.pickAdb();
      if (p) {
        if (win32.basename(p).toLowerCase() !== "adb.exe") throw new Error("Choose adb.exe from Android platform-tools.");
        deps.setAdbPath(p);
      }
      return deps.link.status();
    },
  };
}

/** PHONE_PAUSED while a real phone is connected (Studio's built-in phone is paused), else null. */
export function phonePaused(link: Pick<PhoneLink, "isConnected">): string | null {
  return link.isConnected() ? PHONE_PAUSED : null;
}

/** Throw PHONE_PAUSED while a real phone is connected. */
export function pausedGuard(link: Pick<PhoneLink, "isConnected">): void {
  const msg = phonePaused(link);
  if (msg) throw new Error(msg);
}
