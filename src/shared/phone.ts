// v3.4.0 IPC contract: plugins / fixtures / mic / music / update flags.
export const MIC_BOARDS = ["emery", "gabbro", "flint"] as const;
export function boardHasMic(board: string | null): boolean {
  return board !== null && (MIC_BOARDS as readonly string[]).includes(board);
}

export type PluginKind = "plugin" | "app" | "builtin";
export interface PluginRow {
  uuid: string; name: string; kind: PluginKind;
  sources: string[];          // "<category>/<item>"
  actions: string[];          // action names
  permissions: string[];      // callerPermissions names, deduped
  configurable: boolean;      // has a plugin settings page
  bundledWith?: string;       // watchapp name when the plugin comes with an app (kind "app")
  inLibrary: boolean;         // in Studio's plugin library (removable)
}
export interface PluginListResult { rows: PluginRow[]; running: boolean; error?: string }
export interface PluginInstallResult { ok: boolean; name?: string; error?: string }

export type Fixtures = Record<string, unknown[]>;
// Form drafts: what the renderer edits. Main builds fixture instances from them.
export interface CalendarEventDraft { name: string; calendar: string; location?: string;
  allDay: boolean; startInMin: number; durationMin: number; daysAhead: number }
export interface PhoneStateDraft { battery: number; wifi: boolean; cell: string; mobileData: boolean }
export interface NotificationDraft { app: string; title: string; body: string; color: string }
export interface SlotDraft { category: string; item: string; index: number; prop: string }
export interface WeatherDraft { name: string; tempC: number; condition: string } // used only when the sim is off
export interface MusicTrack { title: string; artist: string; album: string; playing: boolean }
export interface FormDrafts {
  phone?: PhoneStateDraft; music?: MusicTrack; calendar?: CalendarEventDraft[];
  notifications?: NotificationDraft[]; slots?: SlotDraft[]; weather?: WeatherDraft;
}
export type FormId = keyof FormDrafts;
export const FORM_KEYS: Record<FormId, string[]> = {
  phone: ["phone/phone_state"], music: ["music/track"], calendar: ["calendar/event"],
  notifications: ["notifications/notification"], slots: ["preferences/complications"],
  weather: ["weather/location", "weather/hour"],
};
export interface FixturesState {
  fixtures: Fixtures;         // the file's object as written (absent keys = emulator defaults)
  drafts: FormDrafts;         // last saved form values (absent = defaults); <userData>/phone-data.json
  rev: number;                // bumps on every write by anyone
  watchChanged: string[];     // keys last changed by the watch (patch 19), cleared on Studio save
  error?: string;             // latest pypkjs fixture-load error line, if any
}
export interface FixturesSaveResult { ok: boolean; state?: FixturesState; conflict?: string[]; error?: string }

export type MicSource =
  | { kind: "live" }
  | { kind: "tone"; hz: number; volume: number }
  | { kind: "noise"; volume: number }
  | { kind: "file"; path: string; loop: boolean };
export interface MicStatus { running: boolean; source: MicSource | null; level?: number; error?: string }
export type MicPermission = "grant" | "deny" | "default";
export interface MicPermissionRow { uuid: string; name: string; permission: MicPermission }

export interface MusicStatus { enabled: boolean; running: boolean; track: MusicTrack | null; error?: string }

export interface UpdateFlags {
  newSdk: string | null;                    // newest remote SDK > every local one
  settingsDot: boolean;                     // cleared by updates:seen
  packUpdates: Record<string, string[]>;    // board -> locales with a higher version
}

// v3.5.0 real-phone link (USB: adb reverse + broadcast, relay helper bridges to pypkjs).
export const PHONE_PAUSED = "Your phone is connected, so Studio's built-in phone is paused. Disconnect it to use this.";
export const ADB_LINK = "https://developer.android.com/tools/releases/platform-tools";
export const UNAUTHORIZED = "Accept the USB debugging prompt on your phone";
export interface AdbDevice { serial: string; state: string; model?: string }
export type PhoneLinkState = "idle" | "waiting" | "connected" | "error";
export interface PhoneLinkStatus {
  state: PhoneLinkState;
  label?: string;          // "Pixel 8" when connected/waiting
  message?: string;        // one of the exact-copy strings, for error
  devices?: AdbDevice[];   // set when the user must choose
  link?: string;           // ADB_LINK when adb is missing
}
