import { invoke } from "@tauri-apps/api/core";
import type { SyncedTask } from "./syncTypes";
import { migrateTasks } from "./taskMap";
import { isDemo, demoTasks, demoNotesDoc } from "./demo";
import { loadOwner, UNKNOWN_OWNER_TAG } from "./syncOwner"; // which reads through this file, only when called
import { isNotesDoc } from "./notesDoc";
import { mendText } from "./cutText";

// TipTap document JSON (shape varies); null until the user has typed anything.
export type NotesDoc = Record<string, unknown> | null;

/** A browser edit and the last synced note the user saw when making it. */
export interface NoteEdit {
  base: string;
  at: number;
}

export interface AppState {
  // Canonical task model carries sync metadata (order/updated_at/tombstone); the UI
  // projects a slim {id,text,done} view via taskMap.visibleTasks().
  tasks: SyncedTask[];
  notesDoc: NotesDoc;
  /** Browser only. Saved in the same write as a local edit, cleared when the note is replaced. */
  noteEdit?: NoteEdit;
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
    const state = readBrowserState() ?? empty;
    knowStoredNotes(state.notesDoc);
    return state;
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
  if (!parsed) return { tasks: [], notesDoc: null, notesDamaged: true };
  const state = checked(parsed.tasks, parsed.notesDoc);
  const edit = parsed.noteEdit as Partial<NoteEdit> | null;
  if (state.notesDoc && typeof edit?.base === "string" && typeof edit.at === "number" && Number.isSafeInteger(edit.at)) {
    state.noteEdit = { base: edit.base, at: edit.at };
  }
  return state;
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

// The notes this tab knows to be in the browser's storage, as text.
let knownNotes = "null";
let onOverwrite: ((notes: Record<string, unknown>) => void) | null = null;

/** This tab shows the stored notes, or stored them itself. */
export function knowStoredNotes(notes: NotesDoc): void {
  knownNotes = JSON.stringify(notes ?? null);
}

/** Told when a save here replaces notes that another tab stored and this one never showed. One
 * listener (App). */
export function watchOverwrites(fn: ((notes: Record<string, unknown>) => void) | null): void {
  onOverwrite = fn;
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

/** `notes` is a document, or anything else when they were damaged. */
export interface AsideNotes {
  at: number;
  notes: unknown;
  /** Whose notes they were (see syncOwner.ts); missing when that isn't known. */
  owner?: string;
}

/** The account the notes on this device belong to right now, or undefined for nobody's. */
async function currentOwner(): Promise<string | undefined> {
  const tag = (await loadOwner())?.tag;
  return tag && tag !== UNKNOWN_OWNER_TAG ? tag : undefined;
}

async function allAside(): Promise<AsideNotes[]> {
  const list = isTauri ? await storeGet(ASIDE_KEY) : JSON.parse(localStorage.getItem(LS_ASIDE_KEY) ?? "[]");
  return Array.isArray(list) ? list : [];
}

/** What was set aside on the recovery screen, oldest first. Notes of an account that isn't the one
 * in use stay stored but out of sight: on a shared computer they are someone else's. */
export async function notesAside(): Promise<AsideNotes[]> {
  const [list, owner] = await Promise.all([allAside(), currentOwner()]);
  return list.filter((n) => !n.owner || n.owner === owner);
}

async function saveAside(list: AsideNotes[]): Promise<void> {
  if (isTauri) await storeSet({ [ASIDE_KEY]: list });
  else localStorage.setItem(LS_ASIDE_KEY, JSON.stringify(list));
}

/** For erasing this device's data: the entries notesAside() shows, or everyone's (`all`). */
export async function eraseNotesAside(all: boolean): Promise<void> {
  const mine = all ? [] : await notesAside();
  const others = all ? [] : (await allAside()).filter((n) => !mine.some((m) => m.at === n.at));
  if (others.length) return saveAside(others);
  if (isTauri) await storeRemove(ASIDE_KEY);
  else localStorage.removeItem(LS_ASIDE_KEY);
}

/** `at` is also how an entry is found again, so no two are the same. */
const withAside = (list: AsideNotes[], notes: unknown, owner: string | undefined): AsideNotes[] => [
  ...list,
  { at: Math.max(Date.now(), ...list.map((n) => n.at + 1)), notes, ...(owner && { owner }) },
];

const hasText = (notes: NotesDoc) => JSON.stringify(notes).includes('"text":');

/** Bring back notes that were set aside. What is on the page now (`current`) goes aside in their
 * place, and first, so neither can get lost on the way. `show` puts them on the page and gives
 * them to saveState. Rejects when they can't be opened or something can't be stored. */
export async function restoreNotesAside(
  at: number,
  current: NotesDoc,
  show: (notes: Record<string, unknown>) => void,
): Promise<void> {
  const notes = (await notesAside()).find((n) => n.at === at)?.notes;
  if (!isNotesDoc(notes)) throw new Error("these notes can't be opened");
  const list = await allAside();
  const kept = hasText(current) ? withAside(list, current, await currentOwner()) : list;
  if (kept !== list) await saveAside(kept);
  show(notes);
  if (await flushState()) await saveAside(kept.filter((n) => n.at !== at));
}

/** The recovery screen's way out: the stored notes move to a key of their own, so the app can
 * start with an empty page. Nothing is deleted. Rejects when that can't be written. */
export async function setNotesAside(): Promise<void> {
  await flushState(); // the newest version is the one to keep
  const list = await allAside();
  const owner = await currentOwner();
  if (isTauri) {
    const notes = await storeGet("notesDoc");
    if (notes != null) await storeSet({ [ASIDE_KEY]: withAside(list, notes, owner), notesDoc: null });
    return;
  }
  const raw = localStorage.getItem(LS_KEY) ?? "{}";
  const current = parseRecord(raw);
  const notes = current ? current.notesDoc : raw; // unreadable as a whole: all of it is kept
  if (notes == null) return;
  // Two writes: the copy first, so a full storage can never cost the notes.
  await saveAside(withAside(list, notes, owner));
  localStorage.setItem(LS_KEY, JSON.stringify({ ...current, notesDoc: null, noteEdit: undefined }));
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

let stopped = false;

/** The page is about to start again because the data here was erased or belongs to someone else
 * now. Closing it saves what is still waiting, and that would put this page's old data back. */
export function stopSaving(): void {
  stopped = true;
  pending = {};
  if (saveTimer) clearTimeout(saveTimer);
}

/** Debounced, partial save. Call freely on every change. */
export function saveState(partial: Partial<AppState>): void {
  if (isDemo() || stopped) return; // ephemeral demo: never persist
  // A received note supersedes any local edit, including one still waiting to be written.
  if ("notesDoc" in partial) partial = { noteEdit: undefined, ...partial };
  pending = { ...pending, ...partial };
  Object.assign(newest, partial);
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flush(), 500);
}

/** Write any change still waiting now: one inside the 500 ms delay, or one whose save failed.
 * Resolves when a save that was already under way is done as well; false when one failed. */
export function flushState(): Promise<boolean> {
  if (saveTimer) clearTimeout(saveTimer);
  return flush();
}

/** The last save, while it is under way. */
let writing: Promise<boolean> | null = null;

function flush(): Promise<boolean> {
  const run = Promise.all([write(), writing]).then((done) => {
    if (writing === run) writing = null;
    return !done.includes(false);
  });
  return (writing = run);
}

async function write(): Promise<boolean> {
  saveTimer = null;
  const toWrite = pending;
  if (Object.keys(toWrite).length === 0) return true;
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
      if ("notesDoc" in toWrite) {
        const there = JSON.stringify(current.notesDoc ?? null);
        const unseen = there !== knownNotes && there !== JSON.stringify(toWrite.notesDoc ?? null);
        if (unseen && current.notesDoc) onOverwrite?.(current.notesDoc);
      }
      localStorage.setItem(LS_KEY, JSON.stringify({ ...current, ...toWrite }));
      if ("notesDoc" in toWrite) knowStoredNotes(toWrite.notesDoc ?? null);
    }
    if (Object.keys(pending).length === 0) onFailing?.(false);
    return true;
  } catch (err) {
    console.error("Focusbox: failed to save state.", err);
    // Keep it for the next try, unless something newer is already waiting or was written.
    const again: Partial<AppState> = {};
    if ("tasks" in toWrite) again.tasks = newest.tasks;
    if ("notesDoc" in toWrite) {
      again.notesDoc = newest.notesDoc;
      again.noteEdit = newest.noteEdit;
    }
    pending = { ...again, ...pending };
    onFailing?.(true);
    return false;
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
