// Reload the app window (View > Reload, Cmd/Ctrl+R, with or without Shift), like a browser.
// Notes, tasks and habits are saved on a short debounce, so a plain reload right after typing
// could drop the last words: everything waiting is written first, then the page reloads.
import { flushState } from "./store";
import { flushHabits } from "./habitsStore";

let reloading = false;

export async function reloadApp(): Promise<void> {
  if (reloading) return;
  reloading = true;
  try {
    await Promise.all([flushState(), flushHabits()]);
  } catch (e) {
    console.error("Focusbox: could not save before reloading.", e);
  }
  window.location.reload();
}

/** Cmd+R on the Mac (Ctrl+R too, as asked), Ctrl+R elsewhere; Shift is the same reload. */
export function isReloadKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "r";
}
