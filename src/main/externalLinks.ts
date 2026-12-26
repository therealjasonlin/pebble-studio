// The main window denies every popup. These exact URLs are the only exception:
// a link to one of them opens in the system browser instead (v3.5.0: the
// "Get platform-tools" link in the Real phone section).
import { ADB_LINK } from "../shared/phone.js";

const ALLOWED: ReadonlySet<string> = new Set([ADB_LINK]);

export function isAllowedExternalUrl(url: string): boolean {
  return ALLOWED.has(url);
}
