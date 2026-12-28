/**
 * Plain-word reasons for a failed app install. pebble-tool's failure text carries
 * the whole command line, terminal colour codes and a "pebble sdk install latest"
 * banner that means nothing inside Studio. The common real cause, an app built with
 * a newer SDK than the watch's firmware accepts, is told apart from the app binary's
 * SDK minor (readAppSdkMinor) against the firmware's (firmwareAppMinor). PURE.
 */

const FALLBACK = "The watch didn't accept the app.";

/** pebble-tool's own reason: no command prefix, no ANSI colours, no SDK-update banner. */
export function cleanInstallError(raw: string): string {
  const text = raw
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/^pebble install .*? failed \(code -?\d+\):/, "");
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "" && !/new SDK is available|pebble sdk install/i.test(l));
  return line ?? FALLBACK;
}

export interface InstallFailureFacts {
  raw: string;
  /** SDK minor the app binary was built with, for the running board. */
  appMinor: number | null;
  activeSdk: string;
  activeIsBundled: boolean;
  /** SDK minor the running firmware accepts. */
  fwMinor: number | null;
  bundledSdk: string;
  /** SDK minor the bundled (Full-featured) firmware accepts for this board. */
  bundledMinor: number | null;
  /** The active SDK can switch Full-featured on (custom, off, not built in). */
  canFullFeatured: boolean;
}

export function describeInstallFailure(f: InstallFailureFacts): string {
  if (f.appMinor === null || f.fwMinor === null || f.appMinor <= f.fwMinor) return cleanInstallError(f.raw);
  const head = `Built with a newer Pebble SDK than ${f.activeSdk}.`;
  const bundledFits = f.bundledMinor !== null && f.bundledMinor >= f.appMinor;
  if (!f.activeIsBundled && bundledFits) {
    return `${head} Switch to SDK ${f.bundledSdk} in Settings → Pebble SDK${f.canFullFeatured ? ", or turn on Full-featured" : ""}.`;
  }
  return `${head} Download a newer SDK in Settings → Pebble SDK.`;
}
