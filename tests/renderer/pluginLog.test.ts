// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { openPluginLog } from "../../src/renderer/pluginLog.js";

describe("openPluginLog", () => {
  it("open log without capture shows the toast", () => {
    const select = vi.fn();
    const toast = vi.fn();
    openPluginLog({ select, setLogFilter: () => false, toast }, "u1", "Transit");
    expect(select).toHaveBeenCalledWith("emulator");
    expect(toast).toHaveBeenCalledWith({ message: "Turn on Show emulator logs in Settings to see plugin logs." });
  });

  it("open log with capture filters and does not toast", () => {
    const setLogFilter = vi.fn(() => true);
    const toast = vi.fn();
    openPluginLog({ select: vi.fn(), setLogFilter, toast }, "u1", "Transit");
    expect(setLogFilter).toHaveBeenCalledWith(["Transit", "u1"]);
    expect(toast).not.toHaveBeenCalled();
  });
});
