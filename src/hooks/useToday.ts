// Today view state: the ranked Todoist tasks (Up next + see all), today's calendar events,
// Done with undo, and Not today.
//
// Network rules (11 Dec 2026, loading rules changed 14 Dec 2026):
// - Load tasks and events when the view opens, after Done, at midnight, on Cmd/Ctrl+R
//   (App.tsx), and when the window comes back into focus after 10+ minutes. No timer
//   polling. A failed load (offline, outage, rate limit) retries by itself with a growing
//   wait (5 s up to 5 min), and at once when the network comes back.
// - Claude re-ranks only when the task list actually changed, so the extra loads don't add
//   Claude calls. The last ranking is cached per day. An answer that was no use counts as
//   asked too: for the same tasks it is asked again after an hour, or on a reload by hand.
// - Done closes the task in Todoist, but only after the 5 s undo window, so Undo never has
//   to write anything. "Not today" never touches Todoist and calls no ranking: it only
//   moves the task down locally.
// - Today's 3 (14 Dec 2026): the daily pick lives here (todayThree.ts has the pure logic),
//   in a ref (source of truth for callbacks) plus a state copy, saved to localStorage.
// - Claude ranks when there is a key; with no key, or when the call fails or answers badly,
//   the local sort is used (todayAi.rankWithFallback).
// Nothing here runs while the feature is off: no Keychain read, no call, no timer. And nothing can be
// read from it either: what was loaded stays in memory for when it opens again (a plan that comes back
// within the hour loads once and doesn't ask Claude again), but the answer is empty until then.
import { useCallback, useEffect, useRef, useState } from "react";
import { dayKey } from "../lib/habits";
import { errorText, getBridge, isRetryable, newRequestId, statusAfterEventsError, type TodayStatus } from "../lib/todayBridge";
import { connectedSources, failedSources, NO_DAYS, onlyFrom, ownerAfter, readAccounts, withAnswer, type AccountDays } from "../lib/calendarSources";
import { eventsAfterEdit } from "../lib/eventEdit";
import { dayWindow, type CalEvent } from "../lib/todayCalendar";
import { RANK_SCHEMA, rankSystemPrompt, rankUserPrompt, rankWithFallback, tasksForAi } from "../lib/todayAi";
import { hiddenToday, localRank, NO_FIRST, skipTask, type FirstProjects, type RankedTask, type TodayTask } from "../lib/todayRank";
import {
  confirmPick,
  dropOut,
  emptyPick,
  fromStored,
  makeCurrent as makeCurrentPick,
  mergeSteps,
  pickMore as pickMorePick,
  reconcile,
  swapRow as swapRowPick,
  urgentCount,
  view,
  type Pick as DayPick,
} from "../lib/todayThree";
import { firstProjectsFor, MODEL_IDS, type TodayModel } from "../lib/todaySettings";

// v3: rankings cached before Today's 3 have no first steps; don't show them.
const K_CACHE = "focusbox-today-cache-v3";
const K_SKIPPED = "focusbox-today-skipped";
const K_PICK = "focusbox-today-three";
const K_STEPS = "focusbox-today-steps";
export const UNDO_MS = 5_000;
/** Waits between automatic retries of a failed load; the last one repeats. */
export const RETRY_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];
/** Coming back to the window re-loads when the last load is older than this. */
export const STALE_MS = 10 * 60_000;

/** What decides whether a re-fetched list needs a new ranking. */
export function taskSignature(tasks: TodayTask[], day: string): string {
  return JSON.stringify([
    day,
    tasks.map((t) => [t.id, t.content, t.project, t.priority, t.due, t.deadline, t.labels, t.minutes, t.parentId]),
  ]);
}

/** The same tasks go to Claude again this long after an answer that was no use. */
export const ASK_AGAIN_MS = 60 * 60_000;

/** What the last ranking was made from ("" = none yet), and when Claude's answer to it was no use. */
export interface RankedFor {
  sig: string;
  uselessAt: number | null;
}

/** Whether a load has to rank: the tasks changed, or it is worth asking Claude once more. */
export function needsRanking(last: RankedFor, sig: string, now: number, byHand: boolean): boolean {
  if (last.sig !== sig) return true;
  if (last.uselessAt === null) return false;
  const waited = now - last.uselessAt;
  return byHand || waited < 0 || waited >= ASK_AGAIN_MS;
}

/** Claude answered (and was paid) but the answer was cut off halfway. Any other error means there
 *  was no answer, so the next load may ask. */
export function paidForNothing(code: string): boolean {
  return code === "bad_response";
}

interface Cache {
  day: string;
  ranked: RankedTask[];
  source: "ai" | "local";
}

function loadJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function saveJson(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* full or private: the cache is only a speed-up */
  }
}

function loadSkipped(day: string): string[] {
  const s = loadJson<{ day: string; ids: string[] }>(K_SKIPPED);
  return s && s.day === day && Array.isArray(s.ids) ? s.ids.filter((x) => typeof x === "string") : [];
}

/** The day's first steps by task id; empty when stored for another day or malformed. */
function loadSteps(day: string): Record<string, string> {
  const s = loadJson<{ day: string; steps: Record<string, string> }>(K_STEPS);
  if (!s || s.day !== day || !s.steps || typeof s.steps !== "object" || Array.isArray(s.steps)) return {};
  return Object.fromEntries(Object.entries(s.steps).filter(([, v]) => typeof v === "string"));
}

function weekday(now: number): string {
  return new Date(now).toLocaleDateString("en-GB", { weekday: "short" });
}

export interface PendingDone {
  item: RankedTask;
  /** Look at Todoist first: the task may have been ticked somewhere else since its clock started. */
  check?: boolean;
}

/** Whether a task is still the one that was started: open, with the same due date. A repeating task
 *  that was ticked elsewhere keeps its id and moves on, and must not be closed twice. */
export function stillOpen(tasks: TodayTask[], task: TodayTask): boolean {
  const now = tasks.find((t) => t.id === task.id);
  return !!now && now.due === task.due;
}

export function useToday(enabled: boolean, model: TodayModel, onConfirm?: (items: RankedTask[]) => void) {
  const [status, setStatus] = useState<TodayStatus | null>(null);
  const [ranked, setRanked] = useState<RankedTask[] | null>(null);
  const [source, setSource] = useState<"ai" | "local" | null>(null);
  const [ranking, setRanking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const eventsRequest = useRef(0);
  // Keep the last known owner through a lapse in credentials. A different
  // account must not inherit these events, a browsed day or an open editor.
  const [calendar, setCalendar] = useState<AccountDays & { owner: string | null }>({ owner: null, ...NO_DAYS });
  const [pendingDone, setPendingDone] = useState<PendingDone | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Done tasks whose close is on its way to Todoist: hidden until the list is re-fetched. */
  const [closing, setClosing] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  /** Today's pick (state copy for rendering; `pickRef` is the source of truth). */
  const [pick, setPickState] = useState<DayPick>(() => emptyPick(dayKey(new Date())));
  const [steps, setStepsState] = useState<Record<string, string>>({});
  /** A failed load is waiting to be retried. */
  const [retrying, setRetrying] = useState(false);
  /** Local day of the last SUCCESSFUL task fetch (null = none since start). A failed load never moves it. */
  const [tasksDay, setTasksDay] = useState<string | null>(null);

  const tasksRef = useRef<TodayTask[]>([]);
  /** The projects that go first, read again with every load of the tasks. */
  const firstRef = useRef<FirstProjects>(NO_FIRST);
  const skippedRef = useRef<string[]>([]);
  const pickRef = useRef<DayPick>(pick);
  const stepsRef = useRef<{ day: string; steps: Record<string, string> }>({ day: "", steps: {} });
  /** The full ranking as last set, for callbacks created once. */
  const rankedRef = useRef<RankedTask[] | null>(null);
  /** The day it is for. */
  const rankedDay = useRef("");
  const seq = useRef(0);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingDone | null>(null);
  /** `closing` as a ref, for callbacks created once. */
  const closingRef = useRef<string[]>([]);
  const rankedFor = useRef<RankedFor>({ sig: "", uselessAt: null });
  /** A reload by hand is waiting: it may ask Claude again. */
  const byHand = useRef(false);
  const lastLoadAt = useRef(0);
  const loading = useRef(false);
  const again = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttempt = useRef(0);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const modelRef = useRef(model);
  modelRef.current = model;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  // The clock below stands still while the view is off. Opening it sets the time in that same render:
  // one render with an old date, and the new look would put today's finished things away.
  const [wasOn, setWasOn] = useState(enabled);
  if (wasOn !== enabled) {
    setWasOn(enabled);
    setNow(Date.now());
  }
  const today = dayKey(new Date(now));

  // The clock for the now line and the day heading. Local only, no network.
  useEffect(() => {
    if (!enabled) return;
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", tick);
    };
  }, [enabled]);

  const setClosingIds = useCallback((fn: (c: string[]) => string[]) => {
    closingRef.current = fn(closingRef.current);
    setClosing(closingRef.current);
  }, []);

  /** Set the pick everywhere at once: ref, state, localStorage. */
  const setPick = useCallback((p: DayPick) => {
    pickRef.current = p;
    setPickState(p);
    saveJson(K_PICK, p);
  }, []);

  const setSteps = useCallback((day: string, steps: Record<string, string>) => {
    stepsRef.current = { day, steps };
    setStepsState(steps);
    saveJson(K_STEPS, { day, steps });
  }, []);

  /** Bring the pick in line with `list`. An empty list changes nothing (a failed or cold load must not wipe a confirmed pick). */
  const reconcileTo = useCallback(
    (list: RankedTask[] | null) => {
      if (!list || list.length === 0) return;
      // A proposal must not pick a task that is hidden (pending Done, or its close is on its
      // way): the row would be invisible and the pick would be one short. A confirmed pick
      // keeps hidden ids, so Undo restores the task to its place.
      const hiddenIds = new Set([...closingRef.current, ...(pendingRef.current ? [pendingRef.current.item.task.id] : [])]);
      const ids = list.map((x) => x.task.id).filter((id) => pickRef.current.confirmed || !hiddenIds.has(id));
      const next = reconcile(pickRef.current, ids, skippedRef.current);
      if (JSON.stringify(next) !== JSON.stringify(pickRef.current)) setPick(next);
    },
    [setPick],
  );

  /** Set the ranking and reconcile the pick against it. */
  const putRanked = useCallback(
    (list: RankedTask[] | null) => {
      rankedRef.current = list;
      rankedDay.current = dayKey(new Date());
      setRanked(list);
      reconcileTo(list);
    },
    [reconcileTo],
  );

  /** Load the day's pick and steps (view opens, day changes), then fit the pick to what is on screen. */
  const loadDay = useCallback(
    (day: string) => {
      pickRef.current = fromStored(loadJson<unknown>(K_PICK), day);
      setPickState(pickRef.current);
      stepsRef.current = { day, steps: loadSteps(day) };
      setStepsState(stepsRef.current.steps);
      reconcileTo(rankedRef.current);
    },
    [reconcileTo],
  );

  /** Rank `tasks`: Claude when there's a key, else (or on any failure) the local sort. */
  /** The ranking's inputs: the tasks, the day, the projects that go first, and who ranks (plain
   *  sort, or which model). */
  const sigFor = useCallback(
    (tasks: TodayTask[], st: TodayStatus | null) =>
      `${taskSignature(tasks, dayKey(new Date()))}|${JSON.stringify(firstRef.current.names)}|${st?.claude ? modelRef.current : "local"}`,
    [],
  );

  const rank = useCallback(async (tasks: TodayTask[], st: TodayStatus | null) => {
    if (!enabledRef.current) return;
    const my = ++seq.current;
    const day = dayKey(new Date());
    const skipped = skippedRef.current;
    const first = firstRef.current;
    let text: string | null = null;
    let note: string | null = null;
    let useless = false;
    const send = st?.claude ? tasksForAi(tasks, day, skipped, first) : [];
    if (send.length) {
      setRanking(true);
      try {
        const b = await getBridge();
        const t = Date.now();
        const reply = await b.claude(
          MODEL_IDS[modelRef.current],
          rankSystemPrompt(first),
          rankUserPrompt(send, day, weekday(t), first),
          RANK_SCHEMA,
          8000,
        );
        if (reply.stopReason === "refusal" || reply.stopReason === "max_tokens") {
          note = "Claude didn't answer, so this is the plain sort";
          useless = true;
        } else text = reply.text;
      } catch (e) {
        useless = paidForNothing(String(e));
        note = `Plain sort: ${errorText(e, "Claude")}`;
      }
    }
    // Also stop when midnight passed while Claude answered: that ranking is for yesterday.
    if (my !== seq.current || !enabledRef.current || dayKey(new Date()) !== day) {
      setRanking(false);
      return;
    }
    // Re-read the skipped list: a Not today tapped while Claude was answering must stay last.
    const r = rankWithFallback(text, tasks, day, skippedRef.current, first);
    if (text !== null && r.source === "local") {
      note = "Claude's answer couldn't be read, so this is the plain sort";
      useless = true;
    }
    putRanked(r.ranked);
    setSource(r.source);
    setAiNote(note);
    const prev = stepsRef.current.day === day ? stepsRef.current.steps : {};
    setSteps(day, mergeSteps(prev, r.ranked));
    setRanking(false);
    // No answer from Claude leaves the signature empty, so the next load asks again. A useless one
    // was paid for: without this, a failing calendar would have it asked again every few minutes.
    const asked = !st?.claude || r.source === "ai" || useless;
    rankedFor.current = { sig: asked ? sigFor(tasks, st) : "", uselessAt: useless ? Date.now() : null };
    saveJson(K_CACHE, { day, ranked: r.ranked, source: r.source } satisfies Cache);
  }, [sigFor, putRanked, setSteps]);

  /** Fetch the tasks, then rank them if they changed. Returns the error code, or null. */
  const refreshTasks = useCallback(
    async (st: TodayStatus | null): Promise<string | null> => {
      if (!st?.todoist) {
        tasksRef.current = [];
        rankedRef.current = null;
        setRanked(null);
        rankedFor.current = { sig: "", uselessAt: null };
        const code = st ? "no_token" : "status";
        setError(code);
        return code;
      }
      try {
        const b = await getBridge();
        const tasks = await b.tasks();
        // Switched off while the request was out: drop the answer, call nothing else.
        if (!enabledRef.current) return null;
        tasksRef.current = tasks;
        firstRef.current = firstProjectsFor(tasks);
        setError(null);
        const hand = byHand.current;
        byHand.current = false;
        if (needsRanking(rankedFor.current, sigFor(tasks, st), Date.now(), hand)) await rank(tasks, st);
        setTasksDay(dayKey(new Date()));
        return null;
      } catch (e) {
        setError(String(e));
        return String(e);
      }
    },
    [rank, sigFor],
  );

  const refreshEvents = useCallback(async (st: TodayStatus | null): Promise<string | null> => {
    const id = ++eventsRequest.current;
    const date = dayKey(new Date());
    const current = () => id === eventsRequest.current && enabledRef.current && date === dayKey(new Date());
    const sources = connectedSources(st);
    if (!sources.length) {
      setCalendar(prev => ({ owner: prev.owner, ...NO_DAYS }));
      return null;
    }
    setCalendar(prev => {
      const owner = ownerAfter(st, prev.owner);
      return { owner, ...(prev.owner === owner ? onlyFrom(prev, sources) : NO_DAYS) };
    });
    const { timeMin, timeMax } = dayWindow(Date.now());
    const codes = await readAccounts(await getBridge(), timeMin, timeMax, sources, (source, answer) => {
      if (!current()) return;
      setCalendar(prev => ({ owner: prev.owner, ...withAnswer(prev, source, answer) }));
      // A refused sign-in shows Reconnect for that account. Other errors (offline, an outage)
      // keep the connection.
      if ("code" in answer) setStatus((s) => statusAfterEventsError(s, answer.code, source));
    });
    return current() ? (codes.find(isRetryable) ?? codes[0] ?? null) : null;
  }, []);

  /** Show an event the user just created or moved at once; the next load brings Google's copy. */
  const applyEvent = useCallback((ev: CalEvent) => {
    // A read started before the edit cannot replace the acknowledged change.
    eventsRequest.current++;
    const now = Date.now();
    setCalendar(prev => prev.owner !== calendar.owner ? prev : {
      ...prev, events: eventsAfterEdit(prev.events ?? [], ev, now),
    });
  }, [calendar.owner]);

  /** A calendar account connected or disconnected: re-read the status and the events, no re-rank. */
  const refreshGoogle = useCallback(async () => {
    if (!enabledRef.current) return; // closed while the sign-in was open in the browser
    const b = await getBridge();
    let st: TodayStatus | null = null;
    try {
      st = await b.status();
    } catch {
      st = null;
    }
    setStatus(st);
    await refreshEvents(st);
  }, [refreshEvents]);

  const clearRetry = useCallback(() => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = null;
  }, []);

  /**
   * Everything, as on opening the view. Also called after a Todoist or Claude key change,
   * on Cmd/Ctrl+R, on coming back to the window and by the retry timer. A load already
   * on its way makes a second call run once more right after it (a key saved mid-load
   * still gets used).
   */
  const refresh = useCallback(async () => {
    if (loading.current) {
      again.current = true;
      return;
    }
    loading.current = true;
    clearRetry();
    try {
      const b = await getBridge();
      let st: TodayStatus | null = null;
      try {
        st = await b.status();
      } catch {
        st = null;
      }
      if (!enabledRef.current) return;
      setStatus(st);
      const errs = await Promise.all([refreshTasks(st), refreshEvents(st)]);
      lastLoadAt.current = Date.now();
      if (enabledRef.current && errs.some(isRetryable)) {
        const ms = RETRY_MS[Math.min(retryAttempt.current, RETRY_MS.length - 1)];
        retryAttempt.current++;
        setRetrying(true);
        retryTimer.current = setTimeout(() => {
          retryTimer.current = null;
          void refreshRef.current();
        }, ms);
      } else {
        retryAttempt.current = 0;
        setRetrying(false);
      }
    } finally {
      loading.current = false;
      if (again.current) {
        again.current = false;
        if (enabledRef.current) void refreshRef.current();
      }
    }
  }, [refreshTasks, refreshEvents, clearRetry]);
  refreshRef.current = refresh;

  const reload = useCallback(() => {
    byHand.current = true;
    return refresh();
  }, [refresh]);

  // Coming back to the window: re-load when the data is 10+ minutes old, or at once when
  // a retry is waiting. The network coming back also retries at once.
  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => {
      if (loading.current) return;
      if (retryTimer.current || Date.now() - lastLoadAt.current > STALE_MS) void refreshRef.current();
    };
    const onOnline = () => {
      // During a load the request may still be waiting on its timeout: load again after it.
      if (loading.current) again.current = true;
      else if (retryTimer.current) void refreshRef.current();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
    };
  }, [enabled]);

  const lastDay = useRef(today);

  // Opening the view: show today's ranking at once (from a moment ago, or the cached one), then fetch,
  // and rank again only what changed. Above the midnight effect, or a new day would load twice.
  useEffect(() => {
    if (!enabled) return;
    const day = dayKey(new Date());
    const again = rankedDay.current === day && rankedRef.current !== null;
    lastDay.current = day;
    skippedRef.current = loadSkipped(day);
    if (!again) {
      rankedFor.current = { sig: "", uselessAt: null };
      rankedRef.current = null;
      setRanked(null);
      setCalendar((prev) => ({ owner: prev.owner, ...NO_DAYS }));
    }
    loadDay(day);
    const cache = again ? null : loadJson<Cache>(K_CACHE);
    if (cache && cache.day === day && Array.isArray(cache.ranked)) {
      putRanked(cache.ranked);
      setSource(cache.source);
    }
    void refresh();
    return () => {
      seq.current++;
      eventsRequest.current++;
      // Switched off: no retry may reach the network.
      clearRetry();
      retryAttempt.current = 0;
      setRetrying(false);
      // Nothing is on the timer from here any more, and what is connected may change meanwhile.
      setActiveId(null);
      setStatus(null);
      setError(null);
      // Switched off inside the undo window: drop the Done, as if Undo was tapped.
      // Nothing for this feature may reach the network while it is off.
      if (doneTimer.current) clearTimeout(doneTimer.current);
      doneTimer.current = null;
      pendingRef.current = null;
      setPendingDone(null);
    };
  }, [enabled, refresh, clearRetry, loadDay, putRanked]);

  // Midnight with the app open (it often stays open for days): start a fresh skip list
  // and load the new day (which tasks are due changes, so this re-ranks once).
  useEffect(() => {
    if (!enabled) return;
    if (lastDay.current === today) return;
    lastDay.current = today;
    skippedRef.current = loadSkipped(today);
    loadDay(today);
    void refreshRef.current();
  }, [enabled, today, loadDay]);

  // ---- Done (closes in Todoist after the undo window) --------------------------------

  const commitDone = useCallback(
    async (p: PendingDone) => {
      const id = p.item.task.id;
      // Keep it hidden while the close is on its way, so it can't be tapped Done twice
      // (on a recurring task that would skip two occurrences).
      setClosingIds((c) => [...c, id]);
      if (pendingRef.current === p) {
        pendingRef.current = null;
        setPendingDone(null);
      }
      try {
        const b = await getBridge();
        if (!p.check || stillOpen(await b.tasks(), p.item.task)) await b.closeTask(id, newRequestId());
        tasksRef.current = tasksRef.current.filter((t) => t.id !== id);
        const rest = rankedRef.current ? rankedRef.current.filter((x) => x.task.id !== id) : null;
        rankedRef.current = rest;
        setRanked(rest);
        // Closed for good: leaves the pick, nothing is added in its place.
        setPick(dropOut(pickRef.current, id));
        setActiveId((a) => (a === id ? null : a));
        setClosingIds((c) => c.filter((x) => x !== id));
        if (enabledRef.current) await refreshRef.current();
      } catch (e) {
        // It is still open in Todoist: show it again, with the reason.
        setClosingIds((c) => c.filter((x) => x !== id));
        reconcileTo(rankedRef.current);
        setError(`Couldn't mark it done in Todoist. ${errorText(e, "Todoist")}`);
      }
    },
    [setPick, setClosingIds, reconcileTo],
  );

  const done = useCallback(
    (item: RankedTask, check = false) => {
      if (pendingRef.current) {
        // A second Done while one is waiting: send the first one now.
        if (doneTimer.current) clearTimeout(doneTimer.current);
        void commitDone(pendingRef.current);
      }
      const p: PendingDone = { item, check };
      pendingRef.current = p;
      setPendingDone(p);
      doneTimer.current = setTimeout(() => void commitDone(p), UNDO_MS);
    },
    [commitDone],
  );

  const undoDone = useCallback(() => {
    if (doneTimer.current) clearTimeout(doneTimer.current);
    doneTimer.current = null;
    pendingRef.current = null;
    setPendingDone(null);
    reconcileTo(rankedRef.current);
  }, [reconcileTo]);

  /** Send a Done that is still in its undo window, and wait for it (before a restart). */
  const flushDone = useCallback(async () => {
    const p = pendingRef.current;
    if (!p) return;
    if (doneTimer.current) clearTimeout(doneTimer.current);
    await commitDone(p);
  }, [commitDone]);

  // Closing the window inside the undo window: send it now rather than lose it.
  useEffect(() => {
    const flush = () => {
      const p = pendingRef.current;
      if (!p) return;
      if (doneTimer.current) clearTimeout(doneTimer.current);
      void commitDone(p);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [commitDone]);

  // ---- Not today, and the pick (local only; none of it calls Claude or Todoist) ----------

  /** Leave a task for another day: down in the list, out of the pick, no ranking call. */
  const notToday = useCallback(
    (item: RankedTask) => {
      const day = dayKey(new Date());
      const id = item.task.id;
      skippedRef.current = skipTask(skippedRef.current, id);
      saveJson(K_SKIPPED, { day, ids: skippedRef.current });
      const list = rankedRef.current ? [...rankedRef.current.filter((x) => x.task.id !== id), item] : null;
      rankedRef.current = list;
      setRanked(list);
      setPick(dropOut(pickRef.current, id));
      // A proposal fills the gap from the ranking (skipped last); a confirmed pick never gains.
      reconcileTo(list);
      setActiveId((a) => (a === id ? null : a));
    },
    [setPick, reconcileTo],
  );

  /** Lock the three in. Their Not today marks go: a skipped task never reaches Claude, so it would get no first step. */
  const confirmThree = useCallback(() => {
    const p = pickRef.current;
    if (skippedRef.current.some((id) => p.ids.includes(id))) {
      skippedRef.current = skippedRef.current.filter((id) => !p.ids.includes(id));
      saveJson(K_SKIPPED, { day: p.day, ids: skippedRef.current });
    }
    const wasConfirmed = p.confirmed;
    setPick(confirmPick(p));
    if (!wasConfirmed) {
      // Who the three are, with titles, for the notes (App writes them there).
      const byId = new Map((rankedRef.current ?? []).map((r) => [r.task.id, r]));
      const rows = p.ids.map((id) => byId.get(id)).filter((r): r is RankedTask => !!r);
      if (rows.length) onConfirmRef.current?.(rows);
    }
  }, [setPick]);

  /** Proposal: put `item` at row `index`. */
  const swapRow = useCallback(
    (index: number, item: RankedTask) => setPick(swapRowPick(pickRef.current, index, item.task.id)),
    [setPick],
  );

  /** Make a task Up next for today; leaves the skipped list if it was there. */
  const makeCurrent = useCallback(
    (item: RankedTask) => {
      const day = dayKey(new Date());
      const id = item.task.id;
      if (skippedRef.current.includes(id)) {
        skippedRef.current = skippedRef.current.filter((x) => x !== id);
        saveJson(K_SKIPPED, { day, ids: skippedRef.current });
      }
      setPick(makeCurrentPick(pickRef.current, id));
    },
    [setPick],
  );

  /** Start a new proposal from the current ranking. */
  const pickMore = useCallback(() => {
    setPick(pickMorePick(dayKey(new Date())));
    reconcileTo(rankedRef.current);
  }, [setPick, reconcileTo]);

  const hide = enabled ? [...(pendingDone ? [pendingDone.item.task.id] : []), ...closing] : [];
  const loaded = enabled ? ranked : null;
  const days = enabled ? calendar : { owner: null, ...NO_DAYS };
  const tasksNow = () => (enabledRef.current ? tasksRef.current : []);
  const visible = loaded ? loaded.filter((r) => !hide.includes(r.task.id)) : null;
  const v = view(pick, loaded, hide);
  const three = { ...v, urgent: urgentCount(
      v.rest.filter((x) => !skippedRef.current.includes(x.task.id)),
      tasksNow(),
      today,
    ) };
  const current = v.current ? { ...v.current, firstStep: v.current.firstStep ?? steps[v.current.task.id] } : null;

  return {
    status: enabled ? status : null,
    ranked: visible,
    source,
    ranking,
    error,
    errorMessage: error ? (error.startsWith("Couldn't") ? error : errorText(error, "Todoist")) : null,
    /** A failed load will be tried again by itself. */
    retrying,
    /** Due-today tasks left out by the parked / claude-done / Ideas rules. */
    hidden: hiddenToday(tasksNow(), today),
    aiNote,
    calendarOwner: days.owner,
    events: days.events,
    /** Calendar accounts that could not be loaded this time. */
    eventsFailed: failedSources(days),
    unreadCalendars: Object.values(days.unread).flat(),
    pendingDone,
    completingIds: hide,
    activeId: enabled ? activeId : null,
    setActiveId,
    now,
    today,
    /** Local day of the last successful task fetch; the start nudge reports this day to the guard, not `today`. */
    tasksDay,
    refresh,
    /** Epoch ms of the last finished load (0 = none yet). The start nudge reports it to the guard. */
    loadedAt: () => lastLoadAt.current,
    /** Bump the clock (a new day is picked up by the day-change effect), then reload when the data is over STALE_MS old. */
    refreshIfStale: async () => {
      setNow(Date.now());
      if (Date.now() - lastLoadAt.current > STALE_MS) await refresh();
    },
    /** Cmd/Ctrl+R and the Retry buttons: load everything now, and ask Claude again if its last answer was no use. */
    reload,
    refreshGoogle,
    applyEvent,
    refreshEvents: () => refreshEvents(status),
    done,
    undoDone,
    flushDone,
    three,
    current,
    confirmThree,
    swapRow,
    makeCurrent,
    notToday,
    pickMore,
    /** For "Add as subtasks": the current tasks, to check an id still exists. */
    tasks: tasksNow,
    localFallback: () => localRank(tasksNow(), today, skippedRef.current, firstRef.current),
  };
}

export type TodayState = ReturnType<typeof useToday>;
