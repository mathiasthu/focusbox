// The Tasks tab's pure logic: priorities, due dates and grouping. No React, no Tauri.
// Todoist's priority numbers run backwards: the API's 4 is P1 (urgent), 1 is P4 (none).

export interface TaskDue {
  /** "2026-12-16", "2026-12-16T15:00:00" (local time) or "2026-12-16T14:00:00Z" (an instant). */
  date: string;
  string: string | null;
  recurring: boolean;
}

export interface ListTask {
  id: string;
  content: string;
  description?: string;
  projectId: string;
  /** Todoist's number: 4 = P1 ... 1 = P4. */
  priority: number;
  due: TaskDue | null;
  parentId: string | null;
}

export interface ProjectRef {
  id: string;
  name: string;
}

export interface TaskList {
  tasks: ListTask[];
  projects: ProjectRef[];
}

export interface TaskPatch {
  content?: string;
  description?: string;
  /** Todoist's words ("tomorrow", "fri 3pm"); "" clears the date. */
  dueString?: string;
  /** Todoist's number (4 = P1). */
  priority?: number;
  projectId?: string;
}

export type UiPriority = 1 | 2 | 3 | 4;

/** API number to the P-number people see: 4 -> 1 (P1), 1 -> 4 (P4). */
export function uiPriority(api: number): UiPriority {
  const n = Math.min(4, Math.max(1, Math.round(api) || 1));
  return (5 - n) as UiPriority;
}

/** P-number to the API number. The same swap, so it is its own inverse. */
export function apiPriority(ui: number): number {
  return 5 - Math.min(4, Math.max(1, Math.round(ui) || 4));
}

/** "P1" to "P3"; P4 (no priority) shows nothing. */
export function priorityLabel(api: number): string | null {
  const p = uiPriority(api);
  return p === 4 ? null : `P${p}`;
}

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface DueParts {
  /** Local day, "YYYY-MM-DD". */
  day: string;
  /** Local "HH:MM", or null for a date without a time. */
  time: string | null;
}

/** Split a Todoist due date into the user's local day and time. */
export function dueParts(date: string): DueParts | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return { day: date, time: null };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(date)) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(date)) {
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return null;
    return { day: dayKey(d), time: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}` };
  }
  return { day: date.slice(0, 10), time: date.slice(11, 16) };
}

/** "15:00" -> "3 PM", "15:30" -> "3:30 PM". */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")} ${ap}` : `${h12} ${ap}`;
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Wed 16 Dec" for a "YYYY-MM-DD" day. */
export function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${WD[dt.getDay()]} ${d} ${MO[dt.getMonth()]}`;
}

export type GroupKey = "overdue" | "today" | string;

export interface TaskGroup {
  key: GroupKey;
  label: string;
  tasks: ListTask[];
}

function sortKey(t: ListTask): [string, string, number] {
  const p = t.due ? dueParts(t.due.date) : null;
  // Untimed tasks after the timed ones of the same day.
  return [p?.day ?? "9999-99-99", p?.time ?? "99:99", -t.priority];
}

function bySchedule(a: ListTask, b: ListTask): number {
  const ka = sortKey(a);
  const kb = sortKey(b);
  return ka[0].localeCompare(kb[0]) || ka[1].localeCompare(kb[1]) || ka[2] - kb[2] || a.content.localeCompare(b.content);
}

/** Overdue, Today, then the next `days` days that have tasks. Undated tasks are left out. */
export function groupTasks(tasks: ListTask[], now: Date, days = 7): TaskGroup[] {
  const today = dayKey(now);
  const last = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const lastDay = dayKey(last);
  const overdue: ListTask[] = [];
  const todayTasks: ListTask[] = [];
  const byDay = new Map<string, ListTask[]>();
  for (const t of tasks) {
    const p = t.due ? dueParts(t.due.date) : null;
    if (!p) continue;
    if (p.day < today) overdue.push(t);
    else if (p.day === today) todayTasks.push(t);
    else if (p.day <= lastDay) byDay.set(p.day, [...(byDay.get(p.day) ?? []), t]);
  }
  const out: TaskGroup[] = [];
  if (overdue.length) out.push({ key: "overdue", label: "Overdue", tasks: overdue.sort(bySchedule) });
  if (todayTasks.length) out.push({ key: "today", label: "Today", tasks: todayTasks.sort(bySchedule) });
  for (const day of [...byDay.keys()].sort()) {
    out.push({ key: day, label: dayLabel(day), tasks: byDay.get(day)!.sort(bySchedule) });
  }
  return out;
}

// ---- Views (the tabs under "Add a task") ----

/** Upcoming (overdue and the next 7 days), every task with no date, or one project
 *  (projectId null = every project). */
export type TasksView = { kind: "upcoming" } | { kind: "nodate" } | { kind: "project"; projectId: string | null };

/** The view as a short string, for localStorage. */
export function viewKey(v: TasksView): string {
  if (v.kind === "project") return v.projectId === null ? "project:*" : `project:${v.projectId}`;
  return v.kind;
}

/** Read viewKey's string back; anything else is Upcoming. */
export function parseView(s: string | null): TasksView {
  if (s === "nodate") return { kind: "nodate" };
  if (s === "project:*") return { kind: "project", projectId: null };
  if (s?.startsWith("project:") && s.length > 8 && s.length <= 80) return { kind: "project", projectId: s.slice(8) };
  return { kind: "upcoming" };
}

/** Every task with no date, one group per project in the user's project order (a task in a
 *  project the list doesn't know goes under "Other", last). */
export function groupNoDate(tasks: ListTask[], projects: ProjectRef[]): TaskGroup[] {
  const known = new Set(projects.map((p) => p.id));
  const byProject = new Map<string, ListTask[]>();
  for (const t of tasks) {
    if (t.due && dueParts(t.due.date)) continue;
    const key = known.has(t.projectId) ? t.projectId : "";
    byProject.set(key, [...(byProject.get(key) ?? []), t]);
  }
  const out: TaskGroup[] = [];
  for (const p of projects) {
    const list = byProject.get(p.id);
    if (list) out.push({ key: `project:${p.id}`, label: p.name, tasks: list.sort(bySchedule) });
  }
  const other = byProject.get("");
  if (other) out.push({ key: "project:", label: "Other", tasks: other.sort(bySchedule) });
  return out;
}

/** One project's tasks (or every task when projectId is null): Overdue, Today and the next
 *  `days` days as in Upcoming, then Later (further out) and No date. */
export function groupProject(tasks: ListTask[], projectId: string | null, now: Date, days = 7): TaskGroup[] {
  const mine = projectId === null ? tasks : tasks.filter((t) => t.projectId === projectId);
  const lastDay = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  const later: ListTask[] = [];
  const undated: ListTask[] = [];
  for (const t of mine) {
    const p = t.due ? dueParts(t.due.date) : null;
    if (!p) undated.push(t);
    else if (p.day > lastDay) later.push(t);
  }
  const out = groupTasks(mine, now, days);
  if (later.length) out.push({ key: "later", label: "Later", tasks: later.sort(bySchedule) });
  if (undated.length) out.push({ key: "nodate", label: "No date", tasks: undated.sort(bySchedule) });
  return out;
}

/** Open tasks per project id, for the project menu. */
export function projectCounts(tasks: ListTask[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tasks) m.set(t.projectId, (m.get(t.projectId) ?? 0) + 1);
  return m;
}

/** The due part of a row's small text: overdue and later rows say which day, the others only
 *  the time (their group title is the day). */
export type DueTone = "overdue" | "today" | "tomorrow" | "later";

/** How a task's date reads at a glance, for its colour in the list: late, today, tomorrow
 *  or further out. `today` is a day key (YYYY-MM-DD). Null without a date. */
export function dueTone(t: ListTask, today: string): DueTone | null {
  const p = t.due ? dueParts(t.due.date) : null;
  if (!p) return null;
  if (p.day < today) return "overdue";
  if (p.day === today) return "today";
  const [y, m, d] = today.split("-").map(Number);
  return p.day === dayKey(new Date(y, m - 1, d + 1)) ? "tomorrow" : "later";
}

export function dueText(t: ListTask, group: GroupKey): string {
  const p = t.due ? dueParts(t.due.date) : null;
  if (!p) return "";
  const time = p.time ? clockLabel(p.time) : "";
  if (group === "overdue" || group === "later") return [dayLabel(p.day), time].filter(Boolean).join(" ");
  return time;
}

/** The text that fills the edit form's due field: what Todoist would show. */
export function dueFieldText(t: ListTask): string {
  if (!t.due) return "";
  if (t.due.recurring && t.due.string) return t.due.string;
  const p = dueParts(t.due.date);
  if (!p) return t.due.string ?? "";
  // "Tue 15 Dec 9:30am": written like the list's days; dueToSend turns it back for Todoist.
  const clock = p.time ? clockLabel(p.time).replace(" ", "").toLowerCase() : "";
  return [dayLabel(p.day), clock].filter(Boolean).join(" ");
}

/** The edit form's due text for Todoist: the weekday in front of a full date goes ("Tue 16
 *  Dec" is "16 Dec"), so changing only the day number can't send a weekday that disagrees. */
export function dueToSend(text: string): string {
  return text.trim().replace(/^(sun|mon|tue|wed|thu|fri|sat)\w*,?\s+(?=\d{1,2}\s+[a-z]{3})/i, "");
}

/** Row small text: project, priority, due, joined by a middle dot. The project is left out
 *  where the view already says it (one project, or No date grouped by project). */
export function rowMeta(t: ListTask, group: GroupKey, projects: ProjectRef[], showProject = true): string[] {
  const project = showProject ? projects.find((p) => p.id === t.projectId)?.name : undefined;
  return [project, priorityLabel(t.priority), dueText(t, group)].filter((s): s is string => !!s);
}

// ---- Quick add (Tasks tab "Add a task") ----
// Todoist's own quick add reads the words ("Call Sam monday p1"); these helpers only show
// what it will pick up, accept a few short forms it doesn't, and work out what to set on the
// new task afterwards from the pills (date, priority, project).

/** Short forms turned into words Todoist reads: "tmr", "tmrw", "tomo" become "tomorrow". */
export function normalizeQuick(text: string): string {
  return text.replace(/\b(tmrw?|tomo|2moro)\b/gi, "tomorrow").trim();
}

const DAY_WORDS: [RegExp, string][] = [
  [/\b(today|tod|tonight)\b/i, "Today"],
  [/\b(tomorrow|tmrw?|tomo|2moro)\b/i, "Tomorrow"],
  [/\bnext week\b/i, "Next week"],
  [/\b(this )?weekend\b/i, "Weekend"],
  [/\bmon(day)?\b/i, "Monday"],
  [/\btue(s|sday)?\b/i, "Tuesday"],
  [/\bwed(nesday)?\b/i, "Wednesday"],
  [/\bthu(r|rs|rsday)?\b/i, "Thursday"],
  [/\bfri(day)?\b/i, "Friday"],
  [/\bsat(urday)?\b/i, "Saturday"],
  [/\bsun(day)?\b/i, "Sunday"],
];

/** What the typed words already set: a priority ("p1"..."p4") and/or a day. */
export function readQuick(text: string): { prio: UiPriority | null; day: string | null } {
  const pm = /(?:^|\s)p([1-4])(?=\s|$)/i.exec(text);
  const day = DAY_WORDS.find(([re]) => re.test(text))?.[1] ?? null;
  return { prio: pm ? (Number(pm[1]) as UiPriority) : null, day };
}

const WHEN = "\\d|other|day|week|month|quarter|year|hour|morning|noon|afternoon|evening|night|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const REPEATS = new RegExp(`\\b(?:(?:every|ev|each)!?\\s+(?:${WHEN})|(?:daily|weekly|monthly|quarterly|yearly)\\b)`, "i");

/** Whether the words make it a repeating task ("every monday"): a picked day would wipe out the rule. */
export const repeatsInWords = (text: string): boolean => REPEATS.test(text);

/** The date pill's choices: Todoist words, "" for no date. */
export const QUICK_DATES: { label: string; due: string }[] = [
  { label: "Today", due: "today" },
  { label: "Tomorrow", due: "tomorrow" },
  { label: "Next week", due: "next monday" },
  { label: "No date", due: "" },
];

/** The day a due word of the pill means, as a day key; "" for no date. */
export function quickDay(due: string, now: Date): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (due === "today") return dayKey(d);
  if (due === "tomorrow") d.setDate(d.getDate() + 1);
  else if (due === "next monday") d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
  else return due; // a picked day, or none
  return dayKey(d);
}

/** What the date pill shows: one of its words, or the picked day ("Sat 20 Feb"). */
export function quickDateLabel(due: string, now: Date): string {
  const word = QUICK_DATES.find((d) => d.due === due || (due !== "" && quickDay(d.due, now) === due));
  // Next week is a Monday: as a picked day it says which one.
  if (word && (word.due === due || word.due !== "next monday")) return word.label;
  const day = new Date(due + "T12:00:00");
  return day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(day.getFullYear() !== now.getFullYear() && { year: "numeric" }) }).replace(",", "");
}

export interface QuickPicks {
  /** A QUICK_DATES due word, a picked day ("2027-02-20"), or null for "whatever the words say, else the view's fallback". */
  due: string | null;
  prio: UiPriority | null;
  projectId: string | null;
}

/** What an untouched pill means in the current view: in Upcoming a task with no date goes on
 *  today (else it would vanish from the list); in No date and in a project view it may stay
 *  undated, and in a project view it goes into that project. */
export interface QuickFallback {
  /** A QUICK_DATES due word; "" for no date. */
  due: string;
  projectId: string | null;
}

export function quickFallback(view: TasksView): QuickFallback {
  if (view.kind === "upcoming") return { due: "today", projectId: null };
  return { due: "", projectId: view.kind === "project" ? view.projectId : null };
}

/** Where a task that was just added went, for a view that doesn't show it. */
export function addedNote(task: ListTask, view: TasksView, projects: ProjectRef[], now: Date): string {
  if (view.kind === "project" && view.projectId !== null && view.projectId !== task.projectId)
    return `Added to ${projects.find((p) => p.id === task.projectId)?.name ?? "another project"}.`;
  const day = task.due ? dueParts(task.due.date)?.day : null;
  if (!day) return "Added without a date. It's under No date.";
  const label = quickDateLabel(day, now);
  const last = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
  if (view.kind === "upcoming") return `Added for ${label}. It shows up here a week before.`;
  return `Added for ${label}. It's under Upcoming${day > last ? " from a week before" : ""}.`;
}

/**
 * What to set on the task Todoist just created. A day that was picked wins over one in the
 * words (the form forgets the pick when a day is typed after it), except over a repeat rule.
 * For priority the words win: they were already applied. An untouched pill means the view's
 * fallback.
 */
export function quickPatch(
  typed: string,
  added: { hasDue: boolean },
  picks: QuickPicks,
  fallback: QuickFallback = { due: "today", projectId: null },
  now = new Date(),
): TaskPatch {
  const words = readQuick(typed);
  const patch: TaskPatch = {};
  // "next monday" can mean another week in Todoist, depending on the account's first weekday.
  const exactDay = (due: string) => (due === "next monday" ? quickDay(due, now) : due);
  if (!added.hasDue) {
    const due = picks.due ?? fallback.due;
    if (due !== "") patch.dueString = exactDay(due);
  } else if (picks.due !== null && !repeatsInWords(typed)) patch.dueString = exactDay(picks.due);
  if (picks.prio !== null && words.prio === null) patch.priority = apiPriority(picks.prio);
  // A "#Project" typed in the name was already applied by Todoist; the view doesn't override it.
  const project = picks.projectId ?? (/(^|\s)#\S/.test(typed) ? null : fallback.projectId);
  if (project) patch.projectId = project;
  return patch;
}
