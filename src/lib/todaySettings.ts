// Today view preferences. All device-local (localStorage), never in the settings sync blob:
// the sync server rejects unknown blob keys (see CLAUDE.md), and nothing from this feature
// syncs in v1. No secret is ever stored here: the Todoist token, the Claude key and the
// Google tokens live in the macOS Keychain, behind the Rust commands in today.rs.
//
// The feature is desktop-only in v1. In the web app `todayAvailable` is false, so the
// switch, the column, the Up next card and the Ask bar never render there.
import { isDemo } from "./demo";
import { oldFirstProjects } from "./oldBuiltIns";
import { isTauri } from "./store";
import { NO_FIRST, type FirstProjects } from "./todayRank";

/** True in the desktop app, and in the local "mock" preview build used for screenshots. */
export const todayAvailable: boolean = isTauri || import.meta.env.MODE === "mock";

export type TodayModel = "haiku" | "sonnet";
/** The day on the start screen of the new look: boxes with lengths and free time, or a simple list. */
export type DayStyle = "boxes" | "list";
export type LeftTab = "today" | "tasks" | "habits";

export const MODEL_IDS: Record<TodayModel, string> = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-6",
};

const K_ENABLED = "focusbox-today-enabled";
const K_MODEL = "focusbox-today-model";
const K_TAB = "focusbox-today-tab";
const K_NOTES = "focusbox-today-notes";
const K_ASK = "focusbox-today-ask";
const K_DAY = "focusbox-day-style";
const K_FIRST = "focusbox-today-first";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  // The web app and the demo never store anything for this feature.
  if (!todayAvailable || isDemo()) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode or full: the setting just doesn't stick */
  }
}

/** Default Off, like the habit tracker. Always off in the web app and the demo. */
export function getTodayEnabled(): boolean {
  if (!todayAvailable || isDemo()) return false;
  return read(K_ENABLED) === "1";
}
export function storeTodayEnabled(on: boolean): void {
  write(K_ENABLED, on ? "1" : "0");
}

export function getTodayModel(): TodayModel {
  return read(K_MODEL) === "sonnet" ? "sonnet" : "haiku";
}
export function storeTodayModel(m: TodayModel): void {
  write(K_MODEL, m);
}

/** What "Looks right" writes: the three in the notes plus steps (also Todoist subtasks), only
 *  the three, or nothing. */
export type NotesMode = "steps" | "tasks" | "off";

export function getNotesMode(): NotesMode {
  const v = read(K_NOTES);
  return v === "tasks" || v === "off" ? v : "steps";
}
export function storeNotesMode(m: NotesMode): void {
  write(K_NOTES, m);
}

/** What the card says about it, next to "Looks right". Steps need the Claude key. */
export function notesModeHint(mode: NotesMode, claude: boolean): string {
  if (mode === "off") return "";
  return mode === "steps" && claude
    ? "Also goes in your notes, with small steps as Todoist subtasks."
    : "Also goes in your notes.";
}

/** The Ask bar, on by default with the Today view. */
export function getAskOn(): boolean {
  return read(K_ASK) !== "0";
}
export function storeAskOn(on: boolean): void {
  write(K_ASK, on ? "1" : "0");
}

export function getDayStyle(): DayStyle {
  return read(K_DAY) === "list" ? "list" : "boxes";
}
export function storeDayStyle(s: DayStyle): void {
  write(K_DAY, s);
}

/** The projects that go first, or null when the list was never written: only then may the old
 *  built-in ones move in. So nothing may store it but a change by the user. */
export function getFirstProjects(): FirstProjects | null {
  const raw = read(K_FIRST);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as { names?: unknown; why?: unknown } | null;
    const names = Array.isArray(v?.names) ? v.names.filter((n): n is string => typeof n === "string" && !!n.trim()) : [];
    return { names, why: typeof v?.why === "string" && v.why ? v.why : NO_FIRST.why };
  } catch {
    return NO_FIRST;
  }
}
export function storeFirstProjects(f: FirstProjects): void {
  write(K_FIRST, JSON.stringify(f));
}
/** What counts for these tasks, just loaded from Todoist. */
export function firstProjectsFor(tasks: { project: string }[]): FirstProjects {
  const saved = getFirstProjects();
  if (saved) return saved;
  const old = oldFirstProjects(tasks);
  if (old) storeFirstProjects(old);
  return old ?? NO_FIRST;
}
/** Add a project at the end, or take one out. An empty list says it in the standard words again. */
export function withFirstProject(f: FirstProjects, name: string): FirstProjects {
  return f.names.includes(name) ? f : { ...f, names: [...f.names, name] };
}
export function withoutFirstProject(f: FirstProjects, name: string): FirstProjects {
  const names = f.names.filter((n) => n !== name);
  return names.length ? { ...f, names } : NO_FIRST;
}

export function getLeftTab(): LeftTab {
  const v = read(K_TAB);
  return v === "habits" || v === "tasks" ? v : "today";
}
export function storeLeftTab(t: LeftTab): void {
  write(K_TAB, t);
}

/** The left column's tabs, in order: Today always, then Habits and Tasks when they are on. */
export function leftTabs(tasksOn: boolean, habitsOn: boolean): LeftTab[] {
  // Tasks sits at the far right (Mathias, 2026-12-22).
  return ["today", ...(habitsOn ? (["habits"] as const) : []), ...(tasksOn ? (["tasks"] as const) : [])];
}

/** The stored tab, or Today when that tab isn't available right now. */
export function effectiveLeftTab(tab: LeftTab, tabs: LeftTab[]): LeftTab {
  return tabs.includes(tab) ? tab : "today";
}
