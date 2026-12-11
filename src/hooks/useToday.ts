// Today view state: the ranked Todoist tasks (Up next + see all), today's calendar events,
// Done with undo, and Skip.
//
// Network rules (approved 11 Dec 2026):
// - Re-rank only when the view opens (app start or switching the feature on) and after
//   Done or Skip. No polling. The last ranking is cached per day so the card shows at once.
// - Done closes the task in Todoist, but only after the 5 s undo window, so Undo never has
//   to write anything. Skip never touches Todoist: it only moves the task down locally.
// - Claude ranks when there is a key; with no key, or when the call fails or answers badly,
//   the local sort is used (todayAi.rankWithFallback).
// Nothing here runs while the feature is off: no Keychain read, no call, no timer.
import { useCallback, useEffect, useRef, useState } from "react";
import { dayKey } from "../lib/habits";
import { errorText, getBridge, newRequestId, statusAfterEventsError, type TodayStatus } from "../lib/todayBridge";
import { dayWindow, type CalEvent } from "../lib/todayCalendar";
import { RANK_SCHEMA, rankSystemPrompt, rankUserPrompt, rankWithFallback, tasksForAi } from "../lib/todayAi";
import { localRank, skipTask, type RankedTask, type TodayTask } from "../lib/todayRank";
import { MODEL_IDS, type TodayModel } from "../lib/todaySettings";

const K_CACHE = "focusbox-today-cache";
const K_SKIPPED = "focusbox-today-skipped";
export const UNDO_MS = 5_000;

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

  const tasksRef = useRef<TodayTask[]>([]);
  const skippedRef = useRef<string[]>([]);
  const seq = useRef(0);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<PendingDone | null>(null);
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
  const rank = useCallback(async (tasks: TodayTask[], st: TodayStatus | null) => {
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
        note = `Plain sort: ${errorText(e)}`;
      }
    }
    if (my !== seq.current) return;
    const r = rankWithFallback(text, tasks, day, skipped);
    if (text !== null && r.source === "local") note = "Claude's answer couldn't be read, so this is the plain sort";
    setRanked(r.ranked);
    setSource(r.source);
    setAiNote(note);
    setRanking(false);
    saveJson(K_CACHE, { day, ranked: r.ranked, source: r.source } satisfies Cache);
  }, []);

  /** Fetch the tasks, then rank them. */
  const refreshTasks = useCallback(
    async (st: TodayStatus | null) => {
      if (!st?.todoist) {
        tasksRef.current = [];
        setRanked(null);
        setError(st ? "no_token" : "offline");
        return;
      }
      try {
        const b = await getBridge();
        const tasks = await b.tasks();
        tasksRef.current = tasks;
        setError(null);
        await rank(tasks, st);
      } catch (e) {
        setError(String(e));
      }
    },
    [rank],
  );

  const refreshEvents = useCallback(async (st: TodayStatus | null) => {
    if (st?.google !== "connected") {
      setEvents(null);
      setEventsError(null);
      return;
    }
    try {
      const b = await getBridge();
      const { timeMin, timeMax } = dayWindow(Date.now());
      setEvents(await b.events(timeMin, timeMax));
      setEventsError(null);
    } catch (e) {
      setEventsError(String(e));
      // Google refused the stored sign-in: show Reconnect. Other errors (offline, an
      // outage) keep the connection.
      setStatus((s) => statusAfterEventsError(s, String(e)));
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

  /** Everything, as on opening the view. Also called after a Todoist or Claude key change. */
  const refresh = useCallback(async () => {
    const b = await getBridge();
    let st: TodayStatus | null = null;
    try {
      st = await b.status();
    } catch {
      st = null;
    }
    setStatus(st);
    await Promise.all([refreshTasks(st), refreshEvents(st)]);
  }, [refreshTasks, refreshEvents]);

  // Midnight with the app open (it often stays open for days): load the new day's
  // calendar and start a fresh skip list. The ranking is left alone; it re-ranks on the
  // next open, Done or Skip, as agreed (no automatic re-rank).
  const lastDay = useRef(today);
  useEffect(() => {
    if (!enabled) return;
    if (lastDay.current === today) return;
    lastDay.current = today;
    skippedRef.current = loadSkipped(today);
    void refreshEvents(statusRef.current);
  }, [enabled, today, refreshEvents]);

  // Opening the view: show today's cached ranking at once, then fetch and re-rank.
  useEffect(() => {
    if (!enabled) return;
    const day = dayKey(new Date());
    lastDay.current = day;
    skippedRef.current = loadSkipped(day);
    const cache = loadJson<Cache>(K_CACHE);
    if (cache && cache.day === day && Array.isArray(cache.ranked)) {
      setRanked(cache.ranked);
      setSource(cache.source);
    }
    void refresh();
    return () => {
      seq.current++;
      // Switched off inside the undo window: drop the Done, as if Undo was tapped.
      // Nothing for this feature may reach the network while it is off.
      if (doneTimer.current) clearTimeout(doneTimer.current);
      doneTimer.current = null;
      pendingRef.current = null;
      setPendingDone(null);
    };
  }, [enabled, refresh]);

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
        if (enabledRef.current) await refreshTasks(statusRef.current);
      } catch (e) {
        // It is still open in Todoist: show it again, with the reason.
        setClosing((c) => c.filter((x) => x !== id));
        setError(`Couldn't mark it done in Todoist. ${errorText(e)}`);
      }
    },
    [refreshTasks],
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
      if (tasksRef.current.length) void rank(tasksRef.current, statusRef.current);
    },
    [rank, activeId],
  );

  const visible = ranked
    ? ranked.filter((r) => r.task.id !== pendingDone?.item.task.id && !closing.includes(r.task.id))
    : null;

  return {
    status,
    ranked: visible,
    source,
    ranking,
    error,
    errorMessage: error ? (error.startsWith("Couldn't") ? error : errorText(error)) : null,
    aiNote,
    events,
    eventsError,
    pendingDone,
    activeId,
    setActiveId,
    now,
    today,
    refresh,
    refreshGoogle,
    refreshEvents: () => refreshEvents(status),
    done,
    undoDone,
    skip,
    /** For "Add as subtasks": the current tasks, to check an id still exists. */
    tasks: () => tasksRef.current,
    localFallback: () => localRank(tasksRef.current, today, skippedRef.current),
  };
}

export type TodayState = ReturnType<typeof useToday>;
