/**
 * Which inspector tab each settings section is mounted on (#18).
 *
 * - emulator: things you fiddle with while testing a watchapp.
 * - settings: Studio / dev-environment preferences that rarely change.
 * - capture:  the Captures group, shown under the capture bar.
 *
 * Only the mounting point changes — every section keeps its existing
 * localStorage keys, so no user setting is lost.
 */
export type SettingsSectionId =
  | "appearance" | "watch" | "time" | "battery" | "sim" | "mic" | "phone" | "language"
  | "health" | "capture" | "sdk" | "keyboard" | "advanced";

export type SettingsTab = "emulator" | "settings" | "capture";

export const SETTINGS_LAYOUT: Record<SettingsTab, SettingsSectionId[]> = {
  emulator: ["time", "battery", "sim", "mic", "phone", "language"],
  settings: ["appearance", "watch", "health", "sdk", "keyboard", "advanced"],
  capture: ["capture"],
};
