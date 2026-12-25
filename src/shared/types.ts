export type PlatformId =
  | "aplite" | "basalt" | "chalk" | "diorite" | "emery" | "flint" | "gabbro";

export interface PlatformInfo {
  id: PlatformId;
  label: string;        // human name, e.g. "Pebble Time"
  machine: string;      // qemu -machine value
  width: number;
  height: number;
  round: boolean;
  color: boolean;
  touch: boolean;       // emery + gabbro only
}

export type ButtonId = "back" | "up" | "select" | "down";
export type ButtonAction = "press" | "hold" | "release";

export interface UpscaleOptions {
  factor: 1 | 2 | 4 | 8;
}

export interface LibraryEntry {
  path: string;
  info?: PbwInfo;
  /** data: URL of a saved watchface thumbnail. */
  thumb?: string;
  error?: string;
}

export interface PbwInfo {
  uuid: string;
  name: string;
  version: string;
  kind: "face" | "app";
  platforms: string[];
  configurable: boolean;
  icon?: string;
  plugin?: { sources: string[]; actions: string[]; permissions: string[]; configurable: boolean };
  pluginOnly?: boolean;
  configPage?: string;
  usesMicrophone?: boolean;
}
