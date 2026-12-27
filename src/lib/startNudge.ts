// Start nudge, frontend half. The decision happens in Rust (src-tauri/src/focusguard.rs,
// Mode::Start); this module is the pure part: the types of what the main window tells it
// inside the guard config (preferences, today's facts, what must survive a restart) and
// the small helpers around them. No React, no Date.now(): callers pass the time in.
//
// Runtime imports from focusGuard.ts are forbidden (focusGuard.ts imports START_OFF from
// here), so only `import type` below.

import { isDemo } from "./demo";
import type { GuardPrefs } from "./focusGuard";
import type { RankedTask } from "./todayRank";
import type { ThreeState } from "./todayThree";

/** Keys typed in another app must not press a button in the nudge for this long. */
export const NUDGE_KEY_DELAY_MS = 1000;

export const WEEKDAYS: { iso: number; label: string }[] = [
  { iso: 1, label: "Mon" },
  { iso: 2, label: "Tue" },
  { iso: 3, label: "Wed" },
  { iso: 4, label: "Thu" },
  { iso: 5, label: "Fri" },
  { iso: 6, label: "Sat" },
  { iso: 7, label: "Sun" },
];

/** What the start nudge remembers across restarts. Rust owns the values and hands them
 * back; the field names are the Rust struct's. */
export interface StartMemory {
  stoppedDay: string;
  snoozedUntil: number;
  snoozesInRow: number;
  rowDay: string;
}

export const EMPTY_START_MEMORY: StartMemory = { stoppedDay: "", snoozedUntil: 0, snoozesInRow: 0, rowDay: "" };

export type StartTodayState = ThreeState | "none";

export interface TodayFacts {
  state: StartTodayState;
  rows: string[];
  currentId: string;
  currentTitle: string;
  firstStep: string;
  currentOnTimer: boolean;
  loadedAt: number;
  day: string;
}

export interface StartConfigPayload {
  enabled: boolean;
  workStartMin: number;
  workEndMin: number;
  days: number[];
  today: TodayFacts;
  memory: StartMemory;
  freshId: number;
  focusLine: string;
}

const NO_FACTS: TodayFacts = {
  state: "none",
  rows: [],
  currentId: "",
  currentTitle: "",
  firstStep: "",
  currentOnTimer: false,
  loadedAt: 0,
  day: "",
};

export const START_OFF: StartConfigPayload = {
  enabled: false,
  workStartMin: 540,
  workEndMin: 1080,
  days: [1, 2, 3, 4, 5, 6, 7],
  today: NO_FACTS,
  memory: EMPTY_START_MEMORY,
  freshId: 0,
  focusLine: "",
};

export type StartTimerPlan =
  | { kind: "none" }
  | { kind: "plain"; reset: boolean }
  | { kind: "task"; id: string; minutes: number | null; reset: boolean };

/** What "Start" in the nudge does to the timer. `reset` is true when the timer ran out and
 * was not reset ("time's up"): the caller resets it first. */
export function planStartTimer(timerStatus: string, taskId: string | null, items: RankedTask[]): StartTimerPlan {
  const reset = timerStatus === "time's up";
  if (taskId === null) return { kind: "plain", reset };
  const hit = items.find((i) => i.task.id === taskId);
  if (!hit) return { kind: "none" };
  return { kind: "task", id: taskId, minutes: hit.task.minutes, reset };
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "HH:MM" to minutes after midnight, or null. */
export function hhmmToMin(s: string): number | null {
  const m = typeof s === "string" ? HHMM.exec(s) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => (typeof v === "string" && DAY.test(v) ? v : "");
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0);

export function normalizeStartMemory(raw: unknown): StartMemory {
  if (!raw || typeof raw !== "object") return { ...EMPTY_START_MEMORY };
  const r = raw as Record<string, unknown>;
  return {
    stoppedDay: day(r.stoppedDay),
    snoozedUntil: count(r.snoozedUntil),
    snoozesInRow: count(r.snoozesInRow),
    rowDay: day(r.rowDay),
  };
}

const MEMORY_KEY = "focusbox-guard-start-memory";

export function getStartMemory(): StartMemory {
  if (isDemo()) return { ...EMPTY_START_MEMORY };
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    return normalizeStartMemory(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...EMPTY_START_MEMORY };
  }
}

export function storeStartMemory(m: StartMemory): void {
  if (isDemo()) return;
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(normalizeStartMemory(m)));
  } catch {
    /* not persisted: the nudge just forgets its answers after a restart */
  }
}

export function stoppedToday(m: StartMemory, today: string): boolean {
  return m.stoppedDay !== "" && m.stoppedDay === today;
}

/** "Resume start nudges" after "Stop for today". */
export function resumeStart(m: StartMemory): StartMemory {
  return { ...m, stoppedDay: "" };
}

/** What Rust needs to know about Today. `view === null` means Today is off or never loaded. */
export function todayFacts(
  view: { state: ThreeState; three: RankedTask[] } | null,
  current: RankedTask | null,
  activeId: string | null,
  loadedAt: number,
  dayStr: string,
  /** The card names a first step (the classic look). */
  steps = true,
): TodayFacts {
  if (!view) return { ...NO_FACTS, rows: [] };
  return {
    state: view.state,
    rows: view.three.map((r) => r.title),
    currentId: current?.task.id ?? "",
    currentTitle: current?.title ?? "",
    firstStep: (steps && current?.firstStep) || "",
    currentOnTimer: activeId !== null && activeId === current?.task.id,
    loadedAt,
    day: dayStr,
  };
}

/** `ready`: Today is on and has a Todoist key. */
export function buildStartConfig(
  prefs: GuardPrefs,
  ready: boolean,
  facts: TodayFacts,
  memory: StartMemory,
  freshId: number,
  focusLine: string,
): StartConfigPayload {
  const s = prefs.startNudge;
  return {
    enabled: prefs.enabled && s.enabled && ready,
    workStartMin: hhmmToMin(s.start) ?? 540,
    workEndMin: hhmmToMin(s.end) ?? 1080,
    days: s.days,
    today: facts,
    memory,
    freshId,
    focusLine: focusLine.trim(),
  };
}

export function nudgeKeysReady(shownAt: number, now: number): boolean {
  return now - shownAt >= NUDGE_KEY_DELAY_MS;
}
