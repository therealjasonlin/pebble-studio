import { assertPbwExists } from "./pbwExists.js";

export interface LibraryInstallResult {
  installed: string[];
  failed: { path: string; error: string }[];
}

/**
 * Install every library app in order, skipping (and reporting) any that fail —
 * e.g. a .pbw that was moved since it was added — so one stale entry never
 * blocks the apps after it or the time/battery re-assert that runs afterwards.
 */
export async function installLibrary(
  paths: string[],
  install: (pbwPath: string) => Promise<void>,
  check: (pbwPath: string) => Promise<void> = assertPbwExists,
): Promise<LibraryInstallResult> {
  const result: LibraryInstallResult = { installed: [], failed: [] };
  for (const p of paths) {
    try {
      await check(p);
      await install(p);
      result.installed.push(p);
    } catch (err) {
      const error = (err instanceof Error ? err.message : String(err)).split("\n")[0].trim();
      console.warn(`[lib] skipped ${p}: ${error}`);
      result.failed.push({ path: p, error });
    }
  }
  return result;
}

export const PLUGIN_ONLY_IN_APPS = "This .pbw is a plugin. Add it in Plugins.";

/** Throws PLUGIN_ONLY_IN_APPS for a plugin-only pbw; an unreadable pbw passes (the install path reports it). */
export async function assertNotPluginOnly(
  pbwPath: string,
  readInfo: (p: string) => Promise<{ pluginOnly?: boolean }>,
): Promise<void> {
  let pluginOnly = false;
  try {
    pluginOnly = (await readInfo(pbwPath)).pluginOnly === true;
  } catch {
    /* fall through */
  }
  if (pluginOnly) throw new Error(PLUGIN_ONLY_IN_APPS);
}

/** Add a .pbw to the Apps library; a plugin-only pbw is rejected (it belongs in Plugins). */
export async function addToApps(
  pbwPath: string,
  add: (p: string) => void,
  readInfo: (p: string) => Promise<{ pluginOnly?: boolean }>,
): Promise<void> {
  await assertNotPluginOnly(pbwPath, readInfo);
  add(pbwPath);
}
