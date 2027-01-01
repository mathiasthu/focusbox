// Today view: which Todoist task is "Up next".
//
// Pure logic, no clock and no I/O: callers pass `today` (a local "YYYY-MM-DD" day key) in.
// The Rust side (today.rs) fetches every active task and hands over a compact copy; this
// file filters it, ranks it with a plain local sort, and writes the one-line "why".
// todayAi.ts may replace the order with Claude's, but this sort is always the fallback.
//
// Which tasks (decided 14 Dec 2026): Todoist's Today set, i.e. due today or overdue.
// Undated tasks only come in when nothing is due today or overdue.
//
// Ranking order (14 Dec 2026, replaces the 11 Dec order where money came before
// priority), highest first:
//   1. deadline or money at risk
//   2. someone else is waiting on it
//   3. priority P1 > P2 > P3 > P4
//   4. inside one priority: the user's "Projects that go first", if there are any
//   5. overdue longest
// Ties keep Todoist's own order (the order the tasks arrived in).

/** One task as today.rs sends it. `priority` is Todoist's API value: 4 = P1, 1 = P4. */
export interface TodayTask {
  id: string;
  content: string;
  project: string;
  priority: number;
  /** Due date "YYYY-MM-DD" (a due datetime is cut to its date), or null. */
  due: string | null;
  /** Hard deadline "YYYY-MM-DD", or null. */
  deadline: string | null;
  labels: string[];
  /** Estimated minutes, or null. */
  minutes: number | null;
  parentId: string | null;
}

/** A ranked task: the original plus what the card shows. */
export interface RankedTask {
  task: TodayTask;
  /** The Todoist title. Claude never rewrites it. */
  title: string;
  /** One line, at most 12 words. */
  reason: string;
  /** The first physical action, from Claude. Shown on the current task. */
  firstStep?: string;
}

export const SKIP_LABELS = ["parked", "claude-done"];
export const SKIP_PROJECTS = ["ideas"];
/** Projects whose tasks go first inside one priority (Settings > Today), and how the card says it. */
export interface FirstProjects {
  names: string[];
  why: string;
}
export const NO_FIRST: FirstProjects = { names: [], why: "Goes first" };
/** The reason that came over from v0.2.81 with the projects that were built in (oldBuiltIns.ts). */
export const MAKES_MONEY = "Makes money";
export const TOP_N = 5;
export const REASON_MAX_WORDS = 12;
export const FIRST_STEP_MAX_WORDS = 10;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Whole days from `a` to `b` (both "YYYY-MM-DD"), calendar-safe (no DST drift). */
export function daysBetween(a: string, b: string): number {
  if (!DAY_RE.test(a) || !DAY_RE.test(b)) return 0;
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

function wellFormed(t: TodayTask): boolean {
  return !!t && typeof t.id === "string" && !!t.content?.trim();
}

function hiddenByRule(t: TodayTask): boolean {
  return (
    t.labels.some((l) => SKIP_LABELS.includes(l.toLowerCase())) ||
    SKIP_PROJECTS.includes(t.project.trim().toLowerCase())
  );
}

/** Tasks that may be ranked at all: not parked, not claude-done, not in Ideas. */
export function eligible(tasks: TodayTask[]): TodayTask[] {
  return tasks.filter((t) => wellFormed(t) && !hiddenByRule(t));
}

/** Due today or overdue (a task with no valid due date is not). */
export function dueByToday(t: TodayTask, today: string): boolean {
  return !!t.due && DAY_RE.test(t.due) && daysBetween(t.due, today) >= 0;
}

/**
 * The tasks Up next picks from: eligible tasks due today or overdue, the same set as
 * Todoist's Today view. Only when there are none, the eligible tasks with no due date.
 */
export function todaySource(tasks: TodayTask[], today: string): TodayTask[] {
  const elig = eligible(tasks);
  const due = elig.filter((t) => dueByToday(t, today));
  return due.length ? due : elig.filter((t) => !t.due);
}

/** Due-today or overdue tasks left out by the label/project rules (shown as "N hidden"). */
export function hiddenToday(tasks: TodayTask[], today: string): TodayTask[] {
  return tasks.filter((t) => wellFormed(t) && hiddenByRule(t) && dueByToday(t, today));
}

// Money at risk: only counts when the task is also due (or overdue) by tomorrow, so a
// "renew domain" task that isn't due for months doesn't jump the queue.
const MONEY_RISK_RE =
  /\b(pay|payment|invoice|bill|renew|renewal|expire|expires|expiring|tax|refund|chargeback|penalty|late fee)\b/i;
// Someone is waiting: said outright, or a named person ("Send the slides to Sam").
const WAITING_RE = /\b(waiting on|waiting for|reply to|get back to|follow up with|promised)\b/i;
const WAITING_LABEL_RE = /wait/i;
// "for Sam", "to Alex", "with Kim": a capitalised name right after for/to/with.
const PERSON_RE = /\b(?:for|to|with)\s+([A-Z][a-z]+)(?:'s)?\b/g;
// Capitalised words after for/to/with that are not people.
const NOT_PEOPLE = new Set([
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December", "The", "My", "Our", "This", "Next", "Google", "Todoist",
  "Claude", "Focusbox",
]);

/**
 * The name of the person waiting, if the title names one ("Send the slides to Sam").
 * `notNames` (lower case) holds words that are never people, e.g. the project names.
 */
export function waitingPerson(content: string, notNames: Set<string> = new Set()): string | null {
  for (const m of content.matchAll(PERSON_RE)) {
    const name = m[1];
    if (!NOT_PEOPLE.has(name) && !notNames.has(name.toLowerCase())) return name;
  }
  return null;
}

export interface Signals {
  /** 1: hard deadline within 3 days (or past), or the title is about money at risk. */
  risk: boolean;
  deadlineIn: number | null;
  waiting: boolean;
  person: string | null;
  /** In one of the projects that go first. */
  first: boolean;
  /** 1 = P1 … 4 = P4. */
  p: number;
  /** Days past due (0 if not overdue or no due date). */
  overdue: number;
  /** Days until due (negative = overdue), or null with no due date. */
  dueIn: number | null;
}

/** `first` only breaks ties inside a level, so `tier` is the same without it. */
export function signals(t: TodayTask, today: string, notNames?: Set<string>, first: FirstProjects = NO_FIRST): Signals {
  const deadlineIn = t.deadline ? daysBetween(today, t.deadline) : null;
  const dueIn = t.due ? daysBetween(today, t.due) : null;
  const moneyDue = dueIn !== null && dueIn <= 1 && MONEY_RISK_RE.test(t.content);
  const risk = (deadlineIn !== null && deadlineIn <= 3) || moneyDue;
  const person = waitingPerson(t.content, notNames ?? new Set([t.project.trim().toLowerCase()]));
  const waiting =
    person !== null || WAITING_RE.test(t.content) || t.labels.some((l) => WAITING_LABEL_RE.test(l));
  const project = t.project.trim().toLowerCase();
  const pr = Number.isFinite(t.priority) ? Math.min(4, Math.max(1, Math.round(t.priority))) : 1;
  const p = 5 - pr;
  const overdue = t.due ? Math.max(0, daysBetween(t.due, today)) : 0;
  return { risk, deadlineIn, waiting, person, first: first.names.some((n) => n.toLowerCase() === project), p, overdue, dueIn };
}

/**
 * The rule level a task sits on: at risk, someone waiting, then P1 to P4. Claude may
 * reorder tasks inside one level but never across levels (enforced in todayAi.ts).
 */
export function tier(s: Signals): number {
  if (s.risk) return 0;
  if (s.waiting) return 1;
  return 1 + s.p;
}

/** Negative when `a` should come first. */
export function compare(a: Signals, b: Signals): number {
  if (a.risk !== b.risk) return a.risk ? -1 : 1;
  if (a.waiting !== b.waiting) return a.waiting ? -1 : 1;
  if (a.p !== b.p) return a.p - b.p;
  if (a.first !== b.first) return a.first ? -1 : 1;
  if (a.overdue !== b.overdue) return b.overdue - a.overdue;
  return 0;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Words in a reason; the "·" separators don't count. */
export function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter((w) => w && w !== "·").length;
}

/** Cut to at most `max` words (separators don't count), dropping a dangling "·". */
export function clipWords(s: string, max = REASON_MAX_WORDS): string {
  const out: string[] = [];
  let n = 0;
  for (const w of s.trim().split(/\s+/).filter(Boolean)) {
    if (w !== "·") {
      if (n === max) break;
      n++;
    }
    out.push(w);
  }
  while (out.length && out[out.length - 1] === "·") out.pop();
  return out.join(" ");
}

/** "Sam is waiting on it · 1 day overdue · 5 min" */
export function localReason(t: TodayTask, s: Signals, why: string = NO_FIRST.why): string {
  const parts: string[] = [];
  if (s.deadlineIn !== null && s.deadlineIn <= 3) {
    parts.push(
      s.deadlineIn < 0 ? "Deadline passed" : s.deadlineIn === 0 ? "Deadline today" : `Deadline in ${plural(s.deadlineIn, "day")}`,
    );
  } else if (s.risk) {
    parts.push(s.overdue > 0 ? "Money at risk" : "Money due soon");
  }
  if (s.person) parts.push(`${s.person} is waiting on it`);
  else if (s.waiting) parts.push("Someone is waiting");
  if (s.p <= 3 && parts.length < 2) parts.push(`P${s.p}`);
  if (s.first && parts.length < 2) parts.push(`${why} (${t.project.trim()})`);
  if (s.overdue > 0) parts.push(`${plural(s.overdue, "day")} overdue`);
  if (t.minutes && t.minutes > 0) parts.push(`${t.minutes} min`);
  if (s.overdue === 0 && s.dueIn === 0) parts.push("Due today");
  if (parts.length === 0) parts.push("Next in your list");
  return clipWords(parts.join(" · "));
}

/** Project names (lower case): words the "someone is waiting" rule never reads as people. */
export function projectNames(tasks: TodayTask[]): Set<string> {
  return new Set(tasks.map((t) => t.project.trim().toLowerCase()).filter(Boolean));
}

/**
 * The plain local sort over `todaySource`. `skipped` ids (tapped Skip today) go to the
 * end, in skip order. Returns every task in the source, ranked.
 */
export function localRank(tasks: TodayTask[], today: string, skipped: string[] = [], first: FirstProjects = NO_FIRST): RankedTask[] {
  const elig = todaySource(tasks, today);
  const notNames = projectNames(eligible(tasks));
  const list = elig.map((task, i) => ({ task, i, s: signals(task, today, notNames, first) }));
  const skipAt = new Map(skipped.map((id, i) => [id, i]));
  list.sort((a, b) => {
    const sa = skipAt.get(a.task.id);
    const sb = skipAt.get(b.task.id);
    if ((sa === undefined) !== (sb === undefined)) return sa === undefined ? -1 : 1;
    if (sa !== undefined && sb !== undefined && sa !== sb) return sa - sb;
    return compare(a.s, b.s) || a.i - b.i;
  });
  return list.map(({ task, s }) => ({ task, title: task.content.trim(), reason: localReason(task, s, first.why) }));
}

/** Move `id` behind every other task (Skip). Never touches Todoist. */
export function skipTask(skipped: string[], id: string): string[] {
  return [...skipped.filter((x) => x !== id), id];
}
