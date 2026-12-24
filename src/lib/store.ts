import { invoke } from "@tauri-apps/api/core";
import type { SyncedTask } from "./syncTypes";
import { migrateTasks } from "./taskMap";
import { isDemo, demoTasks, demoNotesDoc } from "./demo";
import { isNotesDoc } from "./notesDoc";
import { mendText } from "./cutText";

// TipTap document JSON (shape varies); null until the user has typed anything.
export type NotesDoc = Record<string, unknown> | null;

export interface AppState {
  // Canonical task model carries sync metadata (order/updated_at/tombstone); the UI
  // projects a slim {id,text,done} view via taskMap.visibleTasks().
  tasks: SyncedTask[];
  notesDoc: NotesDoc;
}

export interface LoadedState extends AppState {
  /** The stored notes can't be opened. They are left as they are; App shows the recovery screen
   * and saves nothing until the user has chosen what to do with them. */
  notesDamaged?: boolean;
}

const LS_KEY = "focusbox-state";
// Notes the user set aside on the recovery screen: a list of { at, notes }, only ever added to.
const ASIDE_KEY = "notesAside";
const LS_ASIDE_KEY = "focusbox-notes-aside";

// True inside the Tauri webview; false in a plain browser (dev preview).
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// --- the app's key/value store (focusbox.json), via app-defined Rust commands ---
//
// `tauri-plugin-store` used to back this. It was dropped because its commands take the
// store's file path from the caller and it has no path-scope facility, which made
// `store:default` an arbitrary-path JSON read/write primitive for anything running in the
// webview — see the header of src-tauri/src/appstore.rs. The commands here hardcode the
// filename in Rust, so the webview never names a path at all. The file format is
// unchanged, so existing installs load as-is.

let cache: Record<string, unknown> | null = null;
let inflight: Promise<Record<string, unknown>> | null = null;

/** The whole store, read once per launch and kept in memory (every write below keeps the
 * cache in step, and nothing outside this process writes the file). */
async function readAll(): Promise<Record<string, unknown>> {
  if (cache) return cache;
  if (!inflight) {
    inflight = invoke<Record<string, unknown> | null>("app_store_read")
      .then((v) => {
        cache = v ?? {};
        return cache;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export async function storeGet<T>(key: string): Promise<T | undefined> {
  return (await readAll())[key] as T | undefined;
}

/** Merge keys into the store and persist. Rejects if the write fails — callers that can
 * tolerate that decide so explicitly.
 *
 * Half an emoji anywhere in the text (older versions could cut one in two) makes the bridge
 * refuse the whole message, so a refused write goes out once more with the halves replaced. */
export async function storeSet(patch: Record<string, unknown>): Promise<void> {
  let sent = patch;
  try {
    await invoke("app_store_write", { patch, remove: [] });
  } catch (err) {
    const mended = JSON.parse(JSON.stringify(patch), (_, v) => (typeof v === "string" ? mendText(v) : v));
    if (JSON.stringify(mended) === JSON.stringify(patch)) throw err;
    await invoke("app_store_write", { patch: mended, remove: [] });
    sent = mended;
  }
  Object.assign(await readAll(), sent);
}

export async function storeRemove(...keys: string[]): Promise<void> {
  await invoke("app_store_write", { patch: {}, remove: keys });
  const c = await readAll();
  for (const k of keys) delete c[k];
}

export async function loadState(): Promise<LoadedState> {
  const empty: AppState = { tasks: [], notesDoc: null };
  try {
    if (isDemo()) {
      return { tasks: demoTasks(), notesDoc: demoNotesDoc() };
    }
    if (isTauri) return checked(await storeGet("tasks"), await storeGet("notesDoc"));
    return readBrowserState() ?? empty;
  } catch (err) {
    console.error("Focusbox: failed to load state, starting fresh.", err);
    return empty;
  }
}

/** The stored notes, but only when the app can open them (see notesDoc.ts for what it needs). */
function checked(tasks: unknown, notes: unknown): LoadedState {
  const state = { tasks: migrateTasks(tasks, Date.now()), notesDoc: null };
  if (notes == null) return state;
  return isNotesDoc(notes) ? { ...state, notesDoc: notes } : { ...state, notesDamaged: true };
}

/** What the browser holds right now, which another tab may have written. Null when there is nothing. */
export function readBrowserState(): LoadedState | null {
  const raw = localStorage.getItem(LS_KEY);
  if (!raw) return null;
  const parsed = parseRecord(raw);
  return parsed ? checked(parsed.tasks, parsed.notesDoc) : { tasks: [], notesDoc: null, notesDamaged: true };
}

/** The browser's record, or null when it isn't one: every save would fail on it, so that is
 * damage too, not a fresh start. */
function parseRecord(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw);
    return typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/** Run `fn` whenever another tab of the web app has saved its notes or tasks. Also once right
 * away when the storage is empty: another tab erased this device's data before this one was
 * listening, and must not see it written back. Never on the desktop, which has one main window
 * and keeps nothing here. */
export function onOtherTabSaved(fn: () => void): () => void {
  if (isTauri || isDemo()) return () => {};
  const now = readBrowserState();
  if (!now || (!now.notesDamaged && !now.notesDoc && now.tasks.length === 0)) fn();
  const onStorage = (e: StorageEvent) => {
    if (e.key === LS_KEY || e.key === null) fn(); // null: the whole storage was emptied
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/** The recovery screen's way out: the stored notes move to a key of their own, so the app can
 * start with an empty page. Nothing is deleted. Rejects when that can't be written. */
export async function setNotesAside(): Promise<void> {
  await flushState(); // the newest version is the one to keep
  const add = (list: unknown, notes: unknown) => [...(Array.isArray(list) ? list : []), { at: Date.now(), notes }];
  if (isTauri) {
    const notes = await storeGet("notesDoc");
    if (notes != null) await storeSet({ [ASIDE_KEY]: add(await storeGet(ASIDE_KEY), notes), notesDoc: null });
    return;
  }
  const raw = localStorage.getItem(LS_KEY) ?? "{}";
  const current = parseRecord(raw);
  const notes = current ? current.notesDoc : raw; // unreadable as a whole: all of it is kept
  if (notes == null) return;
  // Two writes: the copy first, so a full storage can never cost the notes.
  const list = JSON.parse(localStorage.getItem(LS_ASIDE_KEY) ?? "[]");
  localStorage.setItem(LS_ASIDE_KEY, JSON.stringify(add(list, notes)));
  localStorage.setItem(LS_KEY, JSON.stringify({ ...current, notesDoc: null }));
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pending: Partial<AppState> = {};
/** The newest value given to saveState for each key, so a failed save is never retried with an
 * older one than a save that has worked since. */
const newest: Partial<AppState> = {};
let onFailing: ((failing: boolean) => void) | null = null;

/** Is this still waiting to be written? */
export function savePending(key: keyof AppState): boolean {
  return key in pending;
}

/** Told `true` when a save fails and `false` once everything is stored again. One listener (App). */
export function watchSaving(fn: ((failing: boolean) => void) | null): void {
  onFailing = fn;
}

/** Debounced, partial save. Call freely on every change. */
export function saveState(partial: Partial<AppState>): void {
  if (isDemo()) return; // ephemeral demo: never persist
  pending = { ...pending, ...partial };
  Object.assign(newest, partial);
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flush(), 500);
}

/** Write any change still waiting now: one inside the 500 ms delay, or one whose save failed. */
export function flushState(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  return flush();
}

async function flush(): Promise<void> {
  saveTimer = null;
  const toWrite = pending;
  if (Object.keys(toWrite).length === 0) return;
  pending = {};
  try {
    if (isTauri) {
      const patch: Record<string, unknown> = {};
      if ("tasks" in toWrite) patch.tasks = toWrite.tasks;
      if ("notesDoc" in toWrite) patch.notesDoc = toWrite.notesDoc;
      await storeSet(patch);
    } else {
      // Browser fallback: merge into a single localStorage record.
      const raw = localStorage.getItem(LS_KEY);
      const current = raw ? JSON.parse(raw) : {};
      localStorage.setItem(LS_KEY, JSON.stringify({ ...current, ...toWrite }));
    }
    if (Object.keys(pending).length === 0) onFailing?.(false);
  } catch (err) {
    console.error("Focusbox: failed to save state.", err);
    // Keep it for the next try, unless something newer is already waiting or was written.
    const again: Partial<AppState> = {};
    if ("tasks" in toWrite) again.tasks = newest.tasks;
    if ("notesDoc" in toWrite) again.notesDoc = newest.notesDoc;
    pending = { ...again, ...pending };
    onFailing?.(true);
  }
}

// The last half second of typing would be lost when the page closes, reloads or is swiped
// away. In the browser the write happens at once, so it makes it. "blur" is for two browser
// windows side by side: what was typed here is stored before typing starts over there.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushState());
  window.addEventListener("blur", () => void flushState());
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushState();
  });
}
