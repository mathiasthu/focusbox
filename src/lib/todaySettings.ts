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
export type Placement = "off" | "suggest" | "auto";
export type LeftTab = "today" | "habits";

export const MODEL_IDS: Record<TodayModel, string> = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
};

const K_ENABLED = "focusbox-today-enabled";
const K_MODEL = "focusbox-today-model";
const K_PLACEMENT = "focusbox-today-placement";
const K_TAB = "focusbox-today-tab";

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

/** Stored only in v1: nothing is written to the calendar yet. Default Suggest. */
export function getPlacement(): Placement {
  const v = read(K_PLACEMENT);
  return v === "off" || v === "auto" ? v : "suggest";
}
export function storePlacement(p: Placement): void {
  write(K_PLACEMENT, p);
}

export function getLeftTab(): LeftTab {
  return read(K_TAB) === "habits" ? "habits" : "today";
}
export function storeLeftTab(t: LeftTab): void {
  write(K_TAB, t);
}
