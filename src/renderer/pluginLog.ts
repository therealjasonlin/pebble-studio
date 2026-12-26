// "Open log" on a plugin row: jump to the Emulator tab and filter the app log to that plugin
// (by name or uuid). When log capture is off there is nothing to filter, so say how to turn it on.
export function openPluginLog(
  deps: { select(id: string): void; setLogFilter(f: string[]): boolean; toast(o: { message: string }): void },
  uuid: string,
  name: string,
): void {
  deps.select("emulator");
  if (!deps.setLogFilter([name, uuid])) {
    deps.toast({ message: "Turn on Show emulator logs in Settings to see plugin logs." });
  }
}
