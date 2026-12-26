/**
 * Post-live battery + time re-assert (v3.6.0), off the boot critical path.
 *
 * The battery level is re-asserted BEFORE the time push (emu-battery's connect
 * re-syncs host time, so the time settings must land after it), but nothing
 * waits for either: this returns at once. A failed battery re-assert is logged
 * and the time push still runs; a throw from the time push is logged too.
 */
export function kickBatteryThenTime(
  battery: { reassert(): Promise<unknown> },
  applyTime: () => void,
  log: (m: string) => void,
  isCancelled: () => boolean = () => false,
): void {
  void battery.reassert()
    .catch((e) => { log(`[battery] post-live reassert failed: ${String(e)}`); })
    // A Stop during the battery retry window: the boot is gone, don't push its time.
    .then(() => { if (!isCancelled()) applyTime(); })
    .catch((e) => { log(`[time] post-live push failed: ${String(e)}`); });
}
