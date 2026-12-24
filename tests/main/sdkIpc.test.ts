import { describe, it, expect, vi } from "vitest";

const handlers = new Map<string, (e: unknown, ...a: unknown[]) => Promise<unknown>>();
vi.mock("electron", () => ({
  ipcMain: { handle: (ch: string, fn: (e: unknown, ...a: unknown[]) => Promise<unknown>) => { handlers.set(ch, fn); }, on: () => {} },
  app: { getPath: () => "C:\\tmp\\ud", isPackaged: false, getVersion: () => "0" },
  dialog: {}, shell: {}, nativeTheme: { on: () => {} }, BrowserWindow: class {},
  net: { fetch: async () => { throw new Error("no network in tests"); } },
}));

describe("sdk IPC sender guard", () => {
  it("every new SDK write handler rejects a non-main sender", async () => {
    const { registerIpc } = await import("../../src/main/ipc.js");
    const main = { webContents: { mainFrame: { id: "main" } } };
    registerIpc(() => main as never);
    const stranger = { senderFrame: { id: "other" } };
    for (const ch of ["sdk:download", "sdk:cancelDownload", "sdk:use", "sdk:remove"]) {
      const h = handlers.get(ch);
      expect(h, ch).toBeTypeOf("function");
      await expect(h!(stranger, "4.17"), ch).rejects.toThrow(/rejected sender/);
    }
  });
});
