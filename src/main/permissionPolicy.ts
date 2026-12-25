/** Renderer permission policy (ruling 13): only the main window may capture audio (the mic level meter). */
export function allowPermission(permission: string, details: { mediaTypes?: readonly string[] }, isMainWindow: boolean): boolean {
  if (!isMainWindow || permission !== "media") return false;
  const t = details.mediaTypes;
  return Array.isArray(t) && t.length === 1 && t[0] === "audio";
}

/** Synchronous permission *check*: no mediaTypes available, so allow only "media" for the main window. */
export function allowPermissionCheck(permission: string, isMainWindow: boolean): boolean {
  return isMainWindow && permission === "media";
}
