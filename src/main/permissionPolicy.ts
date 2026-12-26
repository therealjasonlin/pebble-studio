/** Renderer permission policy (ruling 13): only the main window may capture audio (the mic level meter). */
export function allowPermission(permission: string, details: { mediaTypes?: readonly string[] }, isMainWindow: boolean): boolean {
  if (!isMainWindow || permission !== "media") return false;
  const t = details.mediaTypes;
  return Array.isArray(t) && t.length === 1 && t[0] === "audio";
}

/** Synchronous permission *check*: no mediaTypes available, so allow only "media" for the main window. */
export function allowPermissionCheck(permission: string, isMainWindow: boolean): boolean {
  return isMainWindow && permission === "media";
}

/** Minimal webContents surface for denyDeviceChoosers (keeps this module electron-free for tests). */
interface ChooserHost {
  on(event: "select-bluetooth-device", listener: (event: { preventDefault(): void }, devices: unknown[], callback: (deviceId: string) => void) => void): unknown;
}

/**
 * Cancel every Web Bluetooth device chooser. Electron's default when
 * `select-bluetooth-device` is unhandled is to auto-select the first device found,
 * so an untrusted Clay/config page could connect to a nearby real watch with no prompt.
 * Studio never uses Web Bluetooth; register this on every webContents.
 */
export function denyDeviceChoosers(wc: ChooserHost): void {
  wc.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
}

/** setDevicePermissionHandler: no renderer is ever granted a HID/serial/USB/Bluetooth device. */
export function allowDevicePermission(): boolean {
  return false;
}
