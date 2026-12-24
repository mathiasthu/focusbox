// What the new look remembers on this device: how far each task got, what was finished today and
// the order the user chose. Not synced on purpose (the sync server takes no new keys, and it is
// this computer's day). Pure logic; useDotDay.ts reads and writes it.
import { cutText } from "./cutText";
import { dayKey } from "./habits";
import { norm } from "./notesThree";

export interface Place {
  /** The small moves. Empty: the task itself is the move. */
  steps: string[];
  step: number;
  /** The known moves are done but the task isn't: "Good. Keep going." */
  open: boolean;
  spentMs: number;
  /** Claude was asked for moves (once per task). */
  asked: boolean;
  /** Moves the user typed here. */
  mine?: string[];
  /** Epoch ms of the last change; old places are dropped. */
  at: number;
}

export interface Did {
  key: string;
  title: string;
  at: number;
  minutes: number;
  /** Stopped before it was finished. */
  half: boolean;
}

export interface DotDay {
  day: string;
  order: string[];
  did: Did[];
  /** Things typed on an empty start screen; they live here until they are done. */
  typed: string[];
  /** From before v0.2.64: the words of notes lines that were worked on. The pick is on the line itself
   *  now (pickedLines.ts); this is emptied once, by moveLines. */
  kept: string[];
  /** The task on the clock and the time it has had so far, saved while it runs, so a restart in the
   *  middle of a long block loses at most a minute. */
  live?: { key: string; title: string; spentMs: number; at: number };
  /** Todoist ids that stay out of sight today: their line in the notes is finished, and whether the
   *  task is finished too is still being asked. */
  asleep: string[];
  /** Kept across days, so a task picks up where it was left. */
  places: Record<string, Place>;
}

const KEEP_PLACE_MS = 14 * 24 * 60 * 60_000;
export const STEP_MAX = 120;

export function emptyDay(day: string): DotDay {
  return { day, order: [], did: [], typed: [], kept: [], asleep: [], places: {} };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

function readPlace(raw: unknown): Place | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const steps = strings(p.steps).slice(0, 12);
  return {
    steps,
    step: Math.min(Math.floor(num(p.step)), Math.max(0, steps.length - 1)),
    open: p.open === true,
    spentMs: num(p.spentMs),
    asked: p.asked === true,
    mine: strings(p.mine),
    at: num(p.at),
  };
}

function readLive(raw: unknown): DotDay["live"] {
  const l = raw as DotDay["live"] | null | undefined;
  return l && typeof l === "object" && typeof l.key === "string" && typeof l.title === "string" && num(l.spentMs) > 0
    ? { key: l.key, title: l.title, spentMs: num(l.spentMs), at: num(l.at) }
    : undefined;
}

/** The clock stopped without anyone saying so (a restart, a switch from the reminder): the time counts
 *  and the task keeps its place, like "Stop here". */
export function settle(d: DotDay): DotDay {
  if (!d.live) return d;
  const { live, ...rest } = d;
  const next = setPlace(rest, live.key, { ...placeOf(rest, live.key, []), spentMs: Math.max(live.spentMs, d.places[live.key]?.spentMs ?? 0) }, live.at);
  if (dayKey(new Date(live.at)) !== d.day) return next; // yesterday's: the time counts, but not as something done today
  return logDid(next, { key: live.key, title: live.title, at: live.at, minutes: Math.max(1, Math.round(live.spentMs / 60_000)), half: true });
}

/** "Cancel": started by accident. The time doesn't count and nothing goes on the day. */
export function cancelled(d: DotDay): DotDay {
  const { live: _live, ...rest } = d;
  return rest;
}

/** Stored data for `day`. From another day only the places (and typed things) come along. */
export function readDay(raw: unknown, day: string, now: number): DotDay {
  if (!raw || typeof raw !== "object") return emptyDay(day);
  const r = raw as Record<string, unknown>;
  const places: Record<string, Place> = {};
  if (r.places && typeof r.places === "object") {
    for (const [k, v] of Object.entries(r.places as Record<string, unknown>)) {
      const p = readPlace(v);
      if (p && now - p.at < KEEP_PLACE_MS) places[k] = p;
    }
  }
  const same = r.day === day;
  const did = same && Array.isArray(r.did) ? r.did : [];
  return {
    day,
    order: same ? strings(r.order) : [],
    typed: strings(r.typed),
    kept: strings(r.kept).slice(-40),
    asleep: same ? strings(r.asleep) : [],
    ...(readLive(r.live) ? { live: readLive(r.live) } : {}),
    places,
    did: did
      .filter((d): d is Did => !!d && typeof d === "object" && typeof (d as Did).key === "string" && typeof (d as Did).title === "string")
      .map((d) => ({ key: d.key, title: d.title, at: num(d.at), minutes: num(d.minutes), half: d.half === true })),
  };
}

export function placeOf(d: DotDay, key: string, steps: string[]): Place {
  return d.places[key] ?? { steps, step: 0, open: false, spentMs: 0, asked: false, at: 0 };
}

const same = (a: string, b: string) => norm(a) === norm(b);

/**
 * Where a task was left, or a fresh start with the moves it comes with. The moves of a task with
 * open subtasks in Todoist are always today's subtasks: one that was added since shows up, one
 * that was finished elsewhere is gone. Only what was done here, and moves typed here, are kept.
 */
export function placeFor(d: DotDay, task: { key: string; steps: string[]; firstStep: string }): Place {
  const own = task.steps.length ? task.steps : task.firstStep ? [task.firstStep] : [];
  const p = placeOf(d, task.key, own);
  if (!task.steps.length) return p.steps.length === 0 && !p.open ? { ...p, steps: own } : p;
  const done = d.places[task.key] ? p.steps.slice(0, p.open ? p.steps.length : p.step) : [];
  const mine = p.steps.slice(done.length).filter((s) => p.mine?.some((m) => same(m, s)));
  const left = [...mine, ...task.steps.filter((s) => !done.some((x) => same(x, s)))];
  return { ...p, steps: [...done, ...left], step: left.length ? done.length : Math.max(0, done.length - 1), open: left.length === 0 };
}

export function setPlace(d: DotDay, key: string, p: Place, now: number): DotDay {
  return { ...d, places: { ...d.places, [key]: { ...p, at: now } } };
}

/** "Did it": the next move, or "keep going" when the known ones are done. `title` stands in for the
 *  move when there was none yet. */
export function nextMove(p: Place, title = ""): Place {
  if (!p.steps.length && title) return { ...p, steps: [title], open: true };
  if (p.step + 1 < p.steps.length) return { ...p, step: p.step + 1, open: false };
  return { ...p, open: true };
}

/** Change the move on screen. Nothing typed keeps the old one. */
export function rewrite(p: Place, text: string): Place {
  const s = cutText(text.replace(/\s+/g, " ").trim(), STEP_MAX);
  if (!s) return p;
  if (!p.steps.length) return { ...p, steps: [s] };
  return { ...p, steps: p.steps.map((x, i) => (i === p.step ? s : x)) };
}

/** Another small move after the last one. */
export function addMove(p: Place, text: string): Place {
  const s = cutText(text.replace(/\s+/g, " ").trim(), STEP_MAX);
  if (!s) return p;
  const steps = [...p.steps, s];
  return { ...p, steps, step: steps.length - 1, open: false, mine: [...(p.mine ?? []), s] };
}

/** Claude's moves arrive, maybe after the clock started: what was already on screen or done stays. */
export function takeMoves(p: Place, moves: string[]): Place {
  const asked = { ...p, asked: true };
  const fresh = moves.filter((m) => m.trim() && !p.steps.some((s) => same(s, m)));
  if (!fresh.length) return asked;
  if (!p.steps.length && !p.open) return { ...asked, steps: fresh };
  const steps = [...p.steps, ...fresh];
  return p.open ? { ...asked, steps, step: p.steps.length, open: false } : { ...asked, steps };
}

/** One dot per task on the day: stopping twice or finishing after a stop keeps one. */
export function logDid(d: DotDay, entry: Did): DotDay {
  return { ...d, did: [...d.did.filter((x) => x.key !== entry.key), entry] };
}

/** The whole task is finished: its place goes. */
export function forget(d: DotDay, key: string): DotDay {
  const { [key]: _gone, ...places } = d.places;
  return {
    ...d,
    places,
    typed: d.typed.filter((t) => `x:${norm(t)}` !== key),
    order: d.order.filter((k) => k !== key),
  };
}

/** The words of notes lines that were worked on before v0.2.64. */
export function oldLines(d: DotDay): string[] {
  return d.kept.filter((k) => d.places[`l:${k}`] || d.did.some((x) => x.key === `l:${k}`));
}

/** Their place, time and dot go to the id the line has now. */
export function moveLines(d: DotDay, ids: Record<string, string>): DotDay {
  const to = (key: string) => (key.startsWith("l:") && ids[key.slice(2)] ? `l:${ids[key.slice(2)]}` : key);
  return {
    ...d,
    kept: [],
    order: d.order.map(to),
    did: d.did.map((x) => ({ ...x, key: to(x.key) })),
    places: Object.fromEntries(Object.entries(d.places).map(([k, p]) => [to(k), p])),
  };
}

/** Undo, or Todoist refused: the task is back where it was, with its time and its earlier dot. */
export function bringBack(
  d: DotDay,
  f: { key: string; title: string; place: Place | null; earlier: Did | null; todoistId: string | null },
  order: string[],
  now: number,
): DotDay {
  const back = f.place ? setPlace(d, f.key, f.place, now) : d;
  const did = d.did.flatMap((x) => (x.key !== f.key ? [x] : f.earlier ? [f.earlier] : []));
  return {
    ...back,
    did,
    typed: f.key.startsWith("x:") && !d.typed.includes(f.title) ? [f.title, ...d.typed] : d.typed,
    asleep: d.asleep.filter((id) => id !== f.todoistId),
    order: [f.key, ...order.filter((k) => k !== f.key)],
  };
}
