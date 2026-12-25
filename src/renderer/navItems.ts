import type { NavItem } from "./components/NavRail.js";

/** Left-rail sections, in order. Settings is pinned to the bottom by CSS. */
export const NAV_ITEMS: NavItem[] = [
  { id: "apps", label: "Apps", icon: "apps" },
  { id: "plugins", label: "Plugins", icon: "plug" },
  { id: "capture", label: "Capture", icon: "capture" },
  { id: "emulator", label: "Emulator", icon: "watch" },
  { id: "settings", label: "Settings", icon: "settings" },
];
