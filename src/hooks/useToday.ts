// Today view state: the ranked Todoist tasks (Up next + see all), today's calendar events,
// Done with undo, and Skip.
//
// Network rules (11 Dec 2026, loading rules changed 14 Dec 2026):
// - Load tasks and events when the view opens, after Done, at midnight, on Cmd/Ctrl+R
//   (App.tsx), and when the window comes back into focus after 10+ minutes. No timer
//   polling. A failed load (offline, outage, rate limit) retries by itself with a growing
//   wait (5 s up to 5 min), and at once when the network comes back.
// - Claude re-ranks only when the task list actually changed (or after Skip), so the
//   extra loads don't add Claude calls. The last ranking is cached per day.
// - Done closes the task in Todoist, but only after the 5 s undo window, so Undo never has
//   to write anything. Skip never touches Todoist: it only moves the task down locally.
// - Claude ranks when there is a key; with no key, or when the call fails or answers badly,
//   the local sort is used (todayAi.rankWithFallback).
// Nothing here runs while the feature is off: no Keychain read, no call, no timer.
import { useCallback, useEffect, useRef, useState } from "react";
import { dayKey } from "../lib/habits";
import { errorText, getBridge, isRetryable, newRequestId, statusAfterEventsError, type TodayStatus } from "../lib/todayBridge";
import { dayWindow, type CalEvent } from "../lib/todayCalendar";
import { RANK_SCHEMA, rankSystemPrompt, rankUserPrompt, rankWithFallback, tasksForAi } from "../lib/todayAi";
import { hiddenToday, localRank, skipTask, type RankedTask, type TodayTask } from "../lib/todayRank";
import { MODEL_IDS, type TodayModel } from "../lib/todaySettings";

// v2: rankings cached before 14 Dec used the old source and order; don't show them.
const K_CACHE = "focusbox-today-cache-v2";
const K_SKIPPED = "focusbox-today-skipped";
const K_PROMOTED = "focusbox-today-promoted";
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

function loadPromoted(day: string): string | null {
  const s = loadJson<{ day: string; id: string }>(K_PROMOTED);
  return s && s.day === day && typeof s.id === "string" ? s.id : null;
}

/** `list` with `id` moved to the front (unchanged when it isn't there). */
export function withPromoted<T extends { task: { id: string } }>(list: T[], id: string | null): T[] {
  if (!id) return list;
  const i = list.findIndex((r) => r.task.id === id);
  return i > 0 ? [list[i], ...list.slice(0, i), ...list.slice(i + 1)] : list;
}

function weekday(now: number): string {
  return new Date(now).toLocaleDateString("en-GB", { weekday: "short" });
}

export interface PendingDone {
  item: RankedTask;
}

export function useToday(enabled: boolean, model: TodayModel) {
  const [status, setStatus] = useState<TodayStatus | null>(null);
  const [ranked, setRanked] = useState<RankedTask[] | null>(null);
  const [source, setSource] = useState<"ai" | "local" | null>(null);
  const [ranking, setRanking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [events, setEvents] = useState<CalEvent[] | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [pendingDone, setPendingDone] = useState<PendingDone | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Done tasks whose close is on its way to Todoist: hidden until the list is re-fetched. */
  const [closing, setClosing] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  /** A task picked from the list to be Up next for today (beats the ranking). */
  const [promotedId, setPromotedId] = useState<string | null>(null);
  /** A failed load is waiting to be retried. */
  const [retrying, setRetrying] = useState(false);

  const tasksRef = useRef<TodayTask[]>([]);
  const skippedRef = useRef<string[]>([]);
  const seq = useRef(0);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingDone | null>(null);
  const rankedSig = useRef("");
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
  const statusRef = useRef<TodayStatus | null>(null);
  statusRef.current = status;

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

  /** Rank `tasks`: Claude when there's a key, else (or on any failure) the local sort. */
  /** The ranking's inputs: the tasks, the day, and who ranks (plain sort, or which model). */
  const sigFor = useCallback(
    (tasks: TodayTask[], st: TodayStatus | null) =>
      `${taskSignature(tasks, dayKey(new Date()))}|${st?.claude ? modelRef.current : "local"}`,
    [],
  );

  const rank = useCallback(async (tasks: TodayTask[], st: TodayStatus | null) => {
    if (!enabledRef.current) return;
    const my = ++seq.current;
    const day = dayKey(new Date());
    const skipped = skippedRef.current;
    let text: string | null = null;
    let note: string | null = null;
    if (st?.claude && tasks.length) {
      setRanking(true);
      try {
        const b = await getBridge();
        const t = Date.now();
        const reply = await b.claude(
          MODEL_IDS[modelRef.current],
          rankSystemPrompt(),
          rankUserPrompt(tasksForAi(tasks, day, skipped), day, weekday(t)),
          RANK_SCHEMA,
          8000,
        );
        if (reply.stopReason === "refusal" || reply.stopReason === "max_tokens") note = "Claude didn't answer, so this is the plain sort";
        else text = reply.text;
      } catch (e) {
        note = `Plain sort: ${errorText(e, "Claude")}`;
      }
    }
    if (my !== seq.current || !enabledRef.current) {
      setRanking(false);
      return;
    }
    const r = rankWithFallback(text, tasks, day, skipped);
    if (text !== null && r.source === "local") note = "Claude's answer couldn't be read, so this is the plain sort";
    setRanked(r.ranked);
    setSource(r.source);
    setAiNote(note);
    setRanking(false);
    // A failed Claude call leaves the signature empty, so the next load asks Claude again.
    rankedSig.current = st?.claude && r.source !== "ai" ? "" : sigFor(tasks, st);
    saveJson(K_CACHE, { day, ranked: r.ranked, source: r.source } satisfies Cache);
  }, [sigFor]);

  /** Fetch the tasks, then rank them if they changed. Returns the error code, or null. */
  const refreshTasks = useCallback(
    async (st: TodayStatus | null): Promise<string | null> => {
      if (!st?.todoist) {
        tasksRef.current = [];
        setRanked(null);
        rankedSig.current = "";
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
        setError(null);
        if (sigFor(tasks, st) !== rankedSig.current) await rank(tasks, st);
        return null;
      } catch (e) {
        setError(String(e));
        return String(e);
      }
    },
    [rank, sigFor],
  );

  const refreshEvents = useCallback(async (st: TodayStatus | null): Promise<string | null> => {
    if (st?.google !== "connected") {
      setEvents(null);
      setEventsError(null);
      return null;
    }
    try {
      const b = await getBridge();
      const { timeMin, timeMax } = dayWindow(Date.now());
      setEvents(await b.events(timeMin, timeMax));
      setEventsError(null);
      return null;
    } catch (e) {
      setEventsError(String(e));
      // Google refused the stored sign-in: show Reconnect. Other errors (offline, an
      // outage) keep the connection.
      setStatus((s) => statusAfterEventsError(s, String(e)));
      return String(e);
    }
  }, []);

  /** Google connected or disconnected: re-read the status and the events, no re-rank. */
  const refreshGoogle = useCallback(async () => {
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

  // Midnight with the app open (it often stays open for days): start a fresh skip list
  // and load the new day (which tasks are due changes, so this re-ranks once).
  const lastDay = useRef(today);
  useEffect(() => {
    if (!enabled) return;
    if (lastDay.current === today) return;
    lastDay.current = today;
    skippedRef.current = loadSkipped(today);
    setPromotedId(loadPromoted(today));
    void refreshRef.current();
  }, [enabled, today]);

  // Opening the view: show today's cached ranking at once, then fetch and re-rank.
  useEffect(() => {
    if (!enabled) return;
    const day = dayKey(new Date());
    lastDay.current = day;
    skippedRef.current = loadSkipped(day);
    setPromotedId(loadPromoted(day));
    const cache = loadJson<Cache>(K_CACHE);
    if (cache && cache.day === day && Array.isArray(cache.ranked)) {
      setRanked(cache.ranked);
      setSource(cache.source);
    }
    void refresh();
    return () => {
      seq.current++;
      // Switched off: no retry may reach the network.
      clearRetry();
      retryAttempt.current = 0;
      rankedSig.current = "";
      setRetrying(false);
      // Switched off inside the undo window: drop the Done, as if Undo was tapped.
      // Nothing for this feature may reach the network while it is off.
      if (doneTimer.current) clearTimeout(doneTimer.current);
      doneTimer.current = null;
      pendingRef.current = null;
      setPendingDone(null);
    };
  }, [enabled, refresh, clearRetry]);

  // ---- Done (closes in Todoist after the undo window) --------------------------------

  const commitDone = useCallback(
    async (p: PendingDone) => {
      const id = p.item.task.id;
      // Keep it hidden while the close is on its way, so it can't be tapped Done twice
      // (on a recurring task that would skip two occurrences).
      setClosing((c) => [...c, id]);
      if (pendingRef.current === p) {
        pendingRef.current = null;
        setPendingDone(null);
      }
      try {
        const b = await getBridge();
        await b.closeTask(id, newRequestId());
        tasksRef.current = tasksRef.current.filter((t) => t.id !== id);
        setRanked((r) => (r ? r.filter((x) => x.task.id !== id) : r));
        setActiveId((a) => (a === id ? null : a));
        setClosing((c) => c.filter((x) => x !== id));
        if (enabledRef.current) await refreshRef.current();
      } catch (e) {
        // It is still open in Todoist: show it again, with the reason.
        setClosing((c) => c.filter((x) => x !== id));
        setError(`Couldn't mark it done in Todoist. ${errorText(e, "Todoist")}`);
      }
    },
    [],
  );

  const done = useCallback(
    (item: RankedTask) => {
      if (pendingRef.current) {
        // A second Done while one is waiting: send the first one now.
        if (doneTimer.current) clearTimeout(doneTimer.current);
        void commitDone(pendingRef.current);
      }
      const p = { item };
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
  }, []);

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

  // ---- Skip (local only) -------------------------------------------------------------

  const skip = useCallback(
    (item: RankedTask) => {
      const day = dayKey(new Date());
      skippedRef.current = skipTask(skippedRef.current, item.task.id);
      saveJson(K_SKIPPED, { day, ids: skippedRef.current });
      // Move it down at once; the re-rank below refines the order.
      setRanked((r) => (r ? [...r.filter((x) => x.task.id !== item.task.id), item] : r));
      if (activeId === item.task.id) setActiveId(null);
      if (promotedId === item.task.id) {
        setPromotedId(null);
        saveJson(K_PROMOTED, { day, id: null });
      }
      if (tasksRef.current.length) void rank(tasksRef.current, statusRef.current);
    },
    [rank, activeId, promotedId],
  );

  // ---- Pick from the list (local only) -------------------------------------------------

  /** Make a task from the list Up next for today. Never touches Todoist. */
  const promote = useCallback((item: RankedTask) => {
    const day = dayKey(new Date());
    const id = item.task.id;
    if (skippedRef.current.includes(id)) {
      skippedRef.current = skippedRef.current.filter((x) => x !== id);
      saveJson(K_SKIPPED, { day, ids: skippedRef.current });
    }
    setPromotedId(id);
    saveJson(K_PROMOTED, { day, id });
  }, []);

  const visible = ranked
    ? withPromoted(
        ranked.filter((r) => r.task.id !== pendingDone?.item.task.id && !closing.includes(r.task.id)),
        promotedId,
      )
    : null;

  return {
    status,
    ranked: visible,
    source,
    ranking,
    error,
    errorMessage: error ? (error.startsWith("Couldn't") ? error : errorText(error, "Todoist")) : null,
    /** A failed load will be tried again by itself. */
    retrying,
    /** Due-today tasks left out by the parked / claude-done / Ideas rules. */
    hidden: hiddenToday(tasksRef.current, today),
    aiNote,
    events,
    eventsError,
    pendingDone,
    activeId,
    setActiveId,
    now,
    today,
    refresh,
    /** Cmd/Ctrl+R and the Retry buttons: load everything now. */
    reload: refresh,
    refreshGoogle,
    refreshEvents: () => refreshEvents(status),
    done,
    undoDone,
    skip,
    promote,
    /** For "Add as subtasks": the current tasks, to check an id still exists. */
    tasks: () => tasksRef.current,
    localFallback: () => localRank(tasksRef.current, today, skippedRef.current),
  };
}

export type TodayState = ReturnType<typeof useToday>;
