// Habit persistence on this device. The habits also sync across devices (App.tsx hands
// them to the sync manager, which merges them with mergeHabits); this file is only the
// local copy, and merged results are written back through saveHabits like local edits.
// Desktop: the app store (focusbox.json) under the key "habits", alongside tasks and
// notesDoc. Browser: localStorage. Demo: nothing is read or written.
//
// The `loadOk` gate: if the stored value can't be read, saving stays off for the session
// so it is never overwritten. App only enables sync after loadHabits has resolved, so a
// merged result can't arrive before the local list was read.
//
// Like saveState in store.ts the save is debounced (500ms); flushHabits() runs a pending
// save at once and is called on pagehide and when the page becomes hidden.
import { isDemo } from "./demo";
import { isTauri, storeGet, storeSet } from "./store";
import { normalizeHabits, type Habit } from "./habits";
import { clampStamp } from "./syncTypes";

const LS_KEY = "focusbox-habits";
const LS_BACKUP_KEY = "focusbox-habits-backup";

let loadOk = false;
let warnedNoSave = false;
let backupRaw: unknown = null;

/** Never rejects: unreadable or malformed data loads as no habits and turns saving off,
 * so the stored value is never overwritten. */
export async function loadHabits(): Promise<Habit[]> {
  loadOk = false;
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
    // Far-future stamps are clamped on load, as tasks are (migrateTasks): otherwise a
    // skewed-clock or hand-edited stamp would win every sync merge and be re-pushed forever.
    const habits = normalizeHabits(raw, now, (t) => clampStamp(t, now, now));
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

let stopped = false;
export type HabitSaveIssue = "unreadable" | "retry" | null;
let onFailing: ((issue: HabitSaveIssue) => void) | null = null;

export function watchHabitSaving(fn: typeof onFailing): void {
  onFailing = fn;
}

/** See stopSaving in store.ts. */
export function stopSavingHabits(): void {
  stopped = true;
  pending = null;
  if (saveTimer) clearTimeout(saveTimer);
}

/** Debounced save of the whole list. Call it from change handlers, not from an effect
 * on the state: an effect would also write the empty initial value before load. */
export function saveHabits(habits: Habit[]): void {
  if (isDemo() || stopped) return;
  if (!loadOk) {
    onFailing?.("unreadable");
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

/** False when the save failed. */
export async function flushHabits(): Promise<boolean> {
  if (saveTimer) clearTimeout(saveTimer);
  await flush();
  return pending === null && (loadOk || !warnedNoSave);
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
    if (pending === toWrite) {
      pending = null;
      onFailing?.(null);
    }
  } catch (err) {
    if (pending === toWrite) onFailing?.("retry");
    console.error("Focusbox: failed to save habits, will retry.", err);
  }
}

if (typeof window !== "undefined" && !isDemo()) {
  window.addEventListener("pagehide", () => void flushHabits());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushHabits();
  });
}
