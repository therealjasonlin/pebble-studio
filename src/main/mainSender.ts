import type { BrowserWindow, IpcMainInvokeEvent } from "electron";

/** The main window, as registerIpc was told how to find it. */
let getMain: () => BrowserWindow | null = () => null;

/** Called once by registerIpc with the app's main-window getter. */
export function setMainWindowGetter(get: () => BrowserWindow | null): void {
  getMain = get;
}

/**
 * Reject an IPC invoke from any frame that isn't the MAIN window's top frame.
 * Applied to EVERY handler (tests/main/ipcSenderSweep.test.ts enforces it). The
 * config-page / Clay child windows carry NO preload, so they never invoke IPC;
 * the clay:* channels are driven by the MAIN window. Before the main window
 * exists (or if the frame was disposed) the strict !== check rejects.
 */
export function assertMainSender(e: Pick<IpcMainInvokeEvent, "senderFrame">): void {
  const main = getMain();
  if (!main || e.senderFrame !== main.webContents.mainFrame) {
    throw new Error("ipc: rejected sender (not the main window)");
  }
}
