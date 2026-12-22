// Which Focusbox this is: the classic one, or the new one built around one round button.
// Read once when the window loads, so a change takes effect when Focusbox restarts
// (Settings > General). Device-local, never in the settings sync blob: the sync server
// rejects unknown keys, and one computer may keep the classic look.
import { isDemo } from "./demo";

export type Design = "classic" | "dot";

const KEY = "focusbox-design";

/** The version picked for the next start. Classic unless the user chose otherwise. */
export function storedDesign(): Design {
  if (isDemo()) return "classic";
  try {
    return localStorage.getItem(KEY) === "dot" ? "dot" : "classic";
  } catch {
    return "classic";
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

/** The version this window is showing. */
export const runningDesign: Design = storedDesign();
