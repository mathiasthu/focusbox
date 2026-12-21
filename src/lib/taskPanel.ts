// Pulling the Tasks header away from the left column opens Tasks in its own window.

/** How far the pointer must travel before a press on the header counts as pulling it out. */
export const PULL_OUT_PX = 12;

export function pulledOut(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= PULL_OUT_PX;
}

/** Where the new window goes (screen points, from the top-left of the main display), so
 * its header ends up under the pointer. Never above or left of the main display's edge. */
export function windowSpot(screenX: number, screenY: number): { x: number; y: number } {
  return { x: Math.max(0, Math.round(screenX - 60)), y: Math.max(0, Math.round(screenY - 44)) };
}
