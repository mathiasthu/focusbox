// The Spotify mini-player was removed in 0.2.44. Only its stored On/Off choice is left,
// because the synced settings blob still carries it as `spotifyEnabled` and devices on an
// older version read it.

import { isDemo } from "./demo";

// ---- Player visibility preference (default on) ----

const KEY = "focusbox-player";

export function getPlayerVisible(): boolean {
  if (isDemo()) return true;
  return localStorage.getItem(KEY) !== "0";
}

export function storePlayerVisible(visible: boolean): void {
  if (isDemo()) return;
  localStorage.setItem(KEY, visible ? "1" : "0");
}
