// Which Focusbox this is: the new one built around one round button, or the classic one.
// Read once when the window loads, so a change takes effect when Focusbox restarts
// (Settings > General). Device-local, never in the settings sync blob: the sync server
// rejects unknown keys, and one computer may keep the classic look.
import { isDemo } from "./demo";

export type Design = "classic" | "dot";

const KEY = "focusbox-design";

/** The version picked for the next start. The new one unless the user chose otherwise. */
export function storedDesign(): Design {
  if (isDemo()) return "classic";
  try {
    return localStorage.getItem(KEY) === "classic" ? "classic" : "dot";
  } catch {
    return "dot";
  }
}

export function storeDesign(d: Design): void {
  if (isDemo()) return;
  try {
    localStorage.setItem(KEY, d);
  } catch {
    /* private mode or full: the choice just doesn't stick */
  }
}

/** How the button of the new look runs down: the dot gets smaller, or it opens into a ring. */
export type Circle = "shrink" | "ring";

const CIRCLE_KEY = "focusbox-circle";

export function storedCircle(): Circle {
  try {
    return localStorage.getItem(CIRCLE_KEY) === "ring" ? "ring" : "shrink";
  } catch {
    return "shrink";
  }
}

export function storeCircle(c: Circle): void {
  if (isDemo()) return;
  try {
    localStorage.setItem(CIRCLE_KEY, c);
  } catch {
    /* private mode or full: the choice just doesn't stick */
  }
}

/** The version this window is showing. */
export const runningDesign: Design = storedDesign();
