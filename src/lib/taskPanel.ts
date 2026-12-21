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
export function windowSpot(clientX: number, clientY: number, zoom = 1): { x: number; y: number } {
  return { x: Math.round(clientX * zoom - 60), y: Math.round(clientY * zoom - 44) };
}
