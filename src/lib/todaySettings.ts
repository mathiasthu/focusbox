// Today view preferences. All device-local (localStorage), never in the settings sync blob:
// the sync server rejects unknown blob keys (see CLAUDE.md), and nothing from this feature
// syncs in v1. No secret is ever stored here: the Todoist token, the Claude key and the
// Google tokens live in the macOS Keychain, behind the Rust commands in today.rs.
//
// The feature is desktop-only in v1. In the web app `todayAvailable` is false, so the
// switch, the column, the Up next card and the Ask bar never render there.
import { isDemo } from "./demo";
import { isTauri } from "./store";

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
