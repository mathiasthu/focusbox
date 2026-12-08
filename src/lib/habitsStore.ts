// Habit persistence, device-local (never synced; see habitsVisibility.ts).
// Desktop: the app store (focusbox.json) under the key "habits", alongside tasks and
// notesDoc. Browser: localStorage. Demo: nothing is read or written.
//
// Like saveState in store.ts the save is debounced (500ms); flushHabits() runs a pending
// save at once and is called on pagehide and when the page becomes hidden.
import { isDemo } from "./demo";
import { isTauri, storeGet, storeSet } from "./store";
import { normalizeHabits, type Habit } from "./habits";

const LS_KEY = "focusbox-habits";
const LS_BACKUP_KEY = "focusbox-habits-backup";

let loadOk = false;
let warnedNoSave = false;
let backupRaw: unknown = null;

/** Never rejects: unreadable or malformed data loads as no habits and turns saving off,
 * so the stored value is never overwritten. */
export async function loadHabits(): Promise<Habit[]> {
  if (isDemo()) {
    loadOk = true;
    return [];
  }
  const now = Date.now();
  try {
    let stored: unknown;
    let raw: unknown;
    if (isTauri) {
      stored = await storeGet("habits");
      raw = stored;
    } else {
      const text = localStorage.getItem(LS_KEY);
      stored = text || undefined;
      raw = text ? JSON.parse(text) : undefined;
    }
    if (raw == null) {
      loadOk = true;
      return [];
    }
    if (!Array.isArray(raw)) {
      console.error("Focusbox: stored habits are not a list, not saving over them.", raw);
      return [];
    }
    const habits = normalizeHabits(raw, now);
    if (habits.length < raw.length) backupRaw = stored;
    loadOk = true;
    return habits;
  } catch (err) {
    console.error("Focusbox: failed to load habits, starting with none.", err);
    return [];
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pending: Habit[] | null = null;

/** Debounced save of the whole list. Call it from change handlers, not from an effect
 * on the state: an effect would also write the empty initial value before load. */
export function saveHabits(habits: Habit[]): void {
  if (isDemo()) return;
  if (!loadOk) {
    if (!warnedNoSave) {
      warnedNoSave = true;
      console.warn("Focusbox: habits did not load, so changes are not being saved.");
    }
    return;
  }
  pending = habits;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flush(), 500);
}

export function flushHabits(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  return flush();
}

async function flush(): Promise<void> {
  saveTimer = null;
  const toWrite = pending;
  if (!toWrite) return;
  try {
    if (isTauri) {
      if (backupRaw !== null) {
        await storeSet({ habitsBackup: backupRaw });
        backupRaw = null;
      }
      await storeSet({ habits: toWrite });
    } else {
      if (backupRaw !== null) {
        localStorage.setItem(LS_BACKUP_KEY, backupRaw as string);
        backupRaw = null;
      }
      localStorage.setItem(LS_KEY, JSON.stringify(toWrite));
    }
    if (pending === toWrite) pending = null;
  } catch (err) {
    console.error("Focusbox: failed to save habits, will retry.", err);
  }
}

if (typeof window !== "undefined" && !isDemo()) {
  window.addEventListener("pagehide", () => void flushHabits());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushHabits();
  });
}
