// "Habit tracker" preference (Settings toggle): shows/hides the habits column to the
// left of the timer in App.tsx (it only appears when the window is wide enough, see
// the .app--habits rules in styles.css). Default OFF, so nobody sees a new column
// until they switch it on. It only hides the column: the habits themselves sync across
// devices (their own "habits" blob) whether the column is on or off.
//
// The switch is device-local on purpose, unlike showTasks (tasksVisibility.ts): it does NOT
// flow through the settings sync blob. The settings blob is whole-object last-writer-
// wins, so a field an older client doesn't know about gets dropped the next time that
// client writes settings, and the sync server rejects unknown blob keys. Keeping the
// switch in localStorage touches neither. Same demo rule as tasksVisibility: the
// ephemeral demo never persists, and it never shows habits (so: always false).
import { isDemo } from "./demo";

const KEY = "focusbox-habits-enabled";

export function getHabitsEnabled(): boolean {
  if (isDemo()) return false;
  return localStorage.getItem(KEY) === "1";
}

export function storeHabitsEnabled(on: boolean): void {
  if (isDemo()) return;
  localStorage.setItem(KEY, on ? "1" : "0");
}

// Older web builds wrote the desktop column's default even on a phone, where it
// had no effect. Keep a separate choice so rotating cannot change either one.
const PHONE_KEY = "focusbox-phone-habits-enabled";

export function getPhoneHabitsEnabled(): boolean {
  return !isDemo() && localStorage.getItem(PHONE_KEY) !== "0";
}

export function storePhoneHabitsEnabled(on: boolean): void {
  if (!isDemo()) localStorage.setItem(PHONE_KEY, on ? "1" : "0");
}
