// Pulling the Tasks header away from the left column opens Tasks in its own window.

/** How far the pointer must travel before a press on the header counts as pulling it out. */
export const PULL_OUT_PX = 12;

export function pulledOut(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= PULL_OUT_PX;
}

/** Where the new window goes, in points from the top-left corner of the main window's
 * page, so its header ends up under the pointer. Measured from the window, not the screen:
 * with two displays the page's screen coordinates start at its own display's corner, and a
 * window placed by them opened on the wrong display. `zoom` is the interface zoom (1 = 100%),
 * which scales the page's own pixels. May be negative (left of or above the window). */
const OUT_KEY = "focusbox-tasks-out";

/** Remember on this device whether Tasks is out in its own window, so the app can open it
 * again at the next start. Only the main window reads and writes this. Cleared only when
 * the window is docked or closed on purpose, never by the app quitting. */
export function rememberOut(out: boolean): void {
  try {
    if (out) localStorage.setItem(OUT_KEY, "1");
    else localStorage.removeItem(OUT_KEY);
  } catch {
    // No storage: the window just does not come back by itself.
  }
}

export function wasOut(): boolean {
  try {
    return localStorage.getItem(OUT_KEY) === "1";
  } catch {
    return false;
  }
}

export function windowSpot(clientX: number, clientY: number, zoom = 1): { x: number; y: number } {
  return { x: Math.round(clientX * zoom - 60), y: Math.round(clientY * zoom - 44) };
}
