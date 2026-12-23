import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type Ref } from "react";
import type { TodayState } from "../../hooks/useToday";
import { useDotDay } from "../../hooks/useDotDay";
import { agenda, runsInto } from "../../lib/dotAgenda";
import { arrange, buildDotTasks, toFront, type DotTask } from "../../lib/dotTasks";
import { bringBack, keepLine } from "../../lib/dotDay";
import type { Habit } from "../../lib/habits";
import type { NoteLine } from "../../lib/notesLater";
import type { PlanLine } from "../../lib/notesPlan";
import type { VisibleTask } from "../../lib/taskMap";
import type { RankedTask } from "../../lib/todayRank";
import type { TodayModel } from "../../lib/todaySettings";
import CrossedOffPrompt from "../CrossedOffPrompt";
import Timer, { type TimerHandle } from "../Timer";
import UndoToast from "../UndoToast";
import { cleanReason } from "../UpNextCard";
import { XIcon } from "../icons";
import DayHabits from "./DayHabits";
import DayPage from "./DayPage";
import DayRail from "./DayRail";
import DoThis from "./DoThis";
import DotCore, { type Added, type Finished, type Mode, type StartTask } from "./DotCore";
import { flyTo } from "./motion";
import "./dot.css";

/** Start a Todoist task by id, or the focus line of the notes (no id). */
export type StartFromOutside = (id: string | null, minutes: number | null) => void;

interface Props {
  timerRef: Ref<TimerHandle>;
  startRef: MutableRefObject<StartFromOutside | null>;
  onTick: (remainingMs: number, status: string) => void;
  onTimeUp: () => void;
  /** The Today view, or null when it is off (and on the web). */
  today: TodayState | null;
  model: TodayModel;
  /** Local day key. */
  day: string;
  /** Every line of a list in the notes, and the line that is the focus task. */
  allLines: PlanLine[];
  focus: NoteLine | null;
  own: VisibleTask[];
  habits: Habit[] | null;
  onHabits: (next: Habit[]) => void;
  /** Deleted habits whose Undo is still on screen. */
  goneHabits: ReadonlySet<string>;
  /** The page with the whole day; null when there is nothing to show on it. */
  whole: { calendar: ((next: RankedTask | null) => ReactNode) | null; tasks: ((open: boolean) => ReactNode) | null; habits: ReactNode } | null;
  notices: ReactNode;
  /** A line was crossed off that looks like a Todoist task that is still open. */
  crossed: { task: RankedTask; done: () => void; no: () => void } | null;
  ask: (() => ReactNode) | null;
  onSettings: () => void;
  onConnections: () => void;
  onConnectCalendar: () => void;
  connecting: boolean;
  notes: ReactNode;
  /** The place of an open line in the notes that can be picked, and marking it: gives its key. */
  findLine: (line: Element) => number | null;
  markLine: (pos: number) => string | null;
  /** Picks a line from outside (the button in the notes toolbar). */
  takeRef: MutableRefObject<((pos: number) => void) | null>;
  /** Something else sits at the bottom of the window. */
  lifted: boolean;
  begin: (t: DotTask | null) => void;
  finish: (t: DotTask) => void;
  undo: (t: DotTask) => void;
  leave: () => void;
  thought: (text: string) => void;
  add: (text: string) => Promise<Added>;
}

const UNDO_MS = 6000;
/** Below these sizes the day, then the notes, are drawers, and the list shows one row; from `TALL` on
 *  it shows two more. Same numbers as the container queries in dot.css. */
const DAY_FITS = 1000;
const NOTES_FIT = 780;
const LOW = 600;
const TALL = 800;

// The new Focusbox: one round button that starts, counts and ticks off. The day is on the left,
// the notes on the right, and both slide away while the clock runs. App.tsx still owns the data;
// this only decides what to show.
export default function DotView(p: Props) {
  const { today } = p;
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const air = useRef<HTMLDivElement>(null);
  const start = useRef<StartTask | null>(null);
  const [day, update] = useDotDay(p.day);
  const [mode, setMode] = useState<Mode>("home");
  const [notesOpen, setNotesOpen] = useState(false);
  const [drawer, setDrawer] = useState<"day" | "notes" | null>(null);
  const [whole, setWhole] = useState(false);
  const [asking, setAsking] = useState(false);
  const [hold, setHold] = useState<string | null>(null);
  const [toast, setToast] = useState<Finished | null>(null);
  const [room, setRoom] = useState({ day: true, notes: true, low: false, tall: false });
  const notesCol = useRef<HTMLElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const i = window.setInterval(tick, 30_000);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(i);
      window.removeEventListener("focus", tick);
    };
  }, []);
  useLayoutEffect(() => {
    const n = root.current;
    if (!n) return;
    const measure = () => {
      const next = { day: n.clientWidth >= DAY_FITS, notes: n.clientWidth >= NOTES_FIT, low: n.clientHeight < LOW, tall: n.clientHeight >= TALL };
      setRoom((r) => (r.day === next.day && r.notes === next.notes && r.low === next.low && r.tall === next.tall ? r : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(n);
    return () => ro.disconnect();
  }, []);

  // ---- the tasks ------------------------------------------------------------------------
  // Until Claude has ranked them (the first time each day) the plain order shows at once.
  const waitingForClaude = !!today && !today.ranked;
  const ranked = today ? (today.ranked ?? (today.tasks().length ? today.localFallback() : null)) : null;
  const rankedKey = waitingForClaude ? `plain${today?.ranking}` : today?.ranked;
  const threeIds = (today?.three.three ?? []).map((r) => r.task.id).join(",");
  const raw = today?.tasks() ?? null;
  const base = useMemo(() => {
    const kept = p.allLines.filter((l) => !l.done && day.kept.includes(l.key));
    return buildDotTasks({
      focus: p.focus && !p.focus.done ? p.focus : null,
      kept,
      ranked: ranked ?? [],
      three: threeIds ? threeIds.split(",") : [],
      all: raw ?? [],
      own: today ? [] : p.own,
      typed: day.typed,
      asleep: day.asleep,
      why: (r) => cleanReason(r.reason) || r.task.project,
      firstStep: (r) => r.firstStep,
    });
  }, [p.focus?.key, p.focus?.done, p.focus?.path.join(), p.allLines, rankedKey, threeIds, raw, today === null, p.own, day.typed, day.kept, day.asleep]); // eslint-disable-line react-hooks/exhaustive-deps
  // The task on top stays there when Claude's order comes in: nothing changes under your hand.
  const pinned = useRef<string | null>(null);
  if (waitingForClaude && !pinned.current && base[0]?.source === "todoist") pinned.current = base[0].key;
  const tasks = useMemo(() => {
    const pin = pinned.current && base[0]?.source === "todoist" ? [pinned.current] : [];
    return arrange(base, day.order.length ? day.order : pin);
  }, [base, day.order]);

  // The focus line stays on the start screen until it is done, also after its mark is gone.
  const focusKey = p.focus && !p.focus.done ? p.focus.key : null;
  useEffect(() => {
    if (focusKey) update((d) => keepLine(d, focusKey));
  }, [focusKey, update]);

  /** "Do this" on a line of the notes: it is the next task from now on. */
  const take = (pos: number) => {
    const key = p.markLine(pos);
    if (!key) return;
    update((d) => keepLine({ ...d, order: toFront(d.order.length ? d.order : tasks.map((t) => t.key), `l:${key}`) }, key));
    if (drawer === "notes") closeDrawer();
  };
  p.takeRef.current = take;

  p.startRef.current = (id, minutes) => {
    if (id === null) {
      start.current?.(tasks.find((t) => t.source === "line" && t.id === focusKey) ?? null, minutes);
      return;
    }
    const known = tasks.find((t) => t.key === `t:${id}`) ?? tasks.find((t) => t.ranked?.task.id === id);
    const task = raw?.find((t) => t.id === id);
    const r: RankedTask | null = today?.ranked?.find((x) => x.task.id === id) ?? (task ? { task, title: task.content, reason: "" } : null);
    start.current?.(
      known ?? (r ? { key: `t:${id}`, source: "todoist", id, title: r.title, why: "", minutes: r.task.minutes, firstStep: r.firstStep ?? "", steps: [], ranked: r } : null),
      minutes,
    );
  };

  // ---- the day --------------------------------------------------------------------------
  const plan = useMemo(() => (today?.events ? agenda(today.events, now) : null), [today?.events, now]);
  const google = today?.status?.google;
  const connect =
    google === "disconnected" || google === "reconnect" ? (
      <div className="dt-rail__connect">
        <button type="button" className="dt-quiet" onClick={p.onConnectCalendar}>
          {google === "reconnect" ? "Reconnect your calendar" : "Show your calendar here"}
        </button>
        {p.connecting && <small role="status">Finish signing in in your browser.</small>}
      </div>
    ) : today?.eventsError && google === "connected" ? (
      <p className="dt-note" role="status">
        Couldn't load your calendar{today.events ? ", these are the last events" : ""}.{" "}
        <button type="button" onClick={() => void today.reload()}>
          Retry
        </button>
      </p>
    ) : null;

  const quiet = mode !== "home";
  const showDay = !!today || !!p.habits || day.did.length > 0;
  const dayShown = !quiet && (room.day || drawer === "day");
  const notesShown = quiet ? notesOpen : room.notes || drawer === "notes";

  useEffect(() => {
    if (!quiet) return;
    setWhole(false);
    setDrawer(null);
    setAsking(false);
  }, [quiet]);
  // A drawer closes like the classic one: Escape, or a press beside it.
  const opener = useRef<HTMLElement | null>(null);
  const openDrawer = (which: "day" | "notes") => {
    opener.current = document.activeElement as HTMLElement | null;
    setDrawer(which);
  };
  const closeDrawer = useCallback(() => {
    setDrawer(null);
    setNotesOpen(false);
    const from = opener.current;
    opener.current = null;
    requestAnimationFrame(() => {
      if (from?.isConnected && (!document.activeElement || document.activeElement === document.body)) from.focus({ preventScroll: true });
    });
  }, []);
  // The smallest windows: the notes lie over the clock as well.
  const over = quiet && notesOpen && !room.notes;
  const floating = over || (!quiet && ((drawer === "day" && !room.day) || (drawer === "notes" && !room.notes)));
  useEffect(() => {
    if (!floating) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closeDrawer();
    };
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.(`.dt-${over ? "notes" : drawer}, .cal-card, .detail, .undo-toast, .modal-backdrop, .habit__menu, .schedule-menu`)) closeDrawer();
    };
    window.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down);
    };
  }, [floating, over, drawer, closeDrawer]);
  const openWhole = p.whole
    ? () => {
        setDrawer(null);
        setAsking(false);
        setWhole(true);
      }
    : undefined;
  // Ask is for typing: the words go in at once.
  useEffect(() => {
    if (!asking) return;
    const f = requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("#ask-input")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(f);
  }, [asking]);

  // ---- finished: one dot flies to its place on the day ---------------------------------
  const land = useCallback((f: Finished, from: DOMRect) => {
    const r = root.current;
    const seat = r?.querySelector(`[data-did="${CSS.escape(f.key)}"]`) ?? null;
    const box = seat?.getBoundingClientRect();
    const col = r?.querySelector<HTMLElement>(".dt-day");
    const wide = !!r && r.clientWidth >= DAY_FITS;
    // While it slides in, aim at where the column will be.
    const slide = col ? new DOMMatrix(getComputedStyle(col).transform).m41 : 0;
    const visible = wide && !!box;
    const target = visible ? seat : (r?.querySelector(".dt-links") ?? null);
    const aim = target && visible && slide ? ({ getBoundingClientRect: () => new DOMRect(box!.left - slide, box!.top, box!.width, box!.height) } as Element) : target;
    flyTo(air.current, from, aim, !f.whole, () => {
      setHold(null);
      if (visible && seat && typeof seat.animate === "function") {
        seat.animate([{ boxShadow: "0 0 0 0 color-mix(in srgb, var(--green) 55%, transparent)" }, { boxShadow: "0 0 0 13px transparent" }], { duration: 480, easing: "ease-out" });
      }
    });
  }, []);
  /** What was finished lately, so Undo or a refusal by Todoist can put everything back. */
  const recent = useRef(new Map<string, Finished>());
  const finished = (f: Finished) => {
    setHold(f.key);
    if (f.task && f.whole) {
      recent.current.set(f.key, f);
      p.finish(f.task);
    } else p.leave();
    setToast(f.task && f.whole ? f : null);
  };
  const restore = (f: Finished) =>
    update((d) =>
      bringBack(d, { ...f, todoistId: f.task?.ranked?.task.id ?? null }, d.order.length ? d.order : tasks.map((t) => t.key), Date.now()),
    );
  // A Todoist Done can be taken back until Todoist hears about it, everything else for a few seconds.
  const todoId = toast?.task?.ranked?.task.id ?? null;
  const waiting = !!todoId && today?.pendingDone?.item.task.id === todoId;
  const sawWaiting = useRef(false);
  useEffect(() => {
    sawWaiting.current = false;
  }, [toast]);
  useEffect(() => {
    if (!toast) return;
    if (waiting) {
      sawWaiting.current = true;
      return;
    }
    if (sawWaiting.current || toast.task?.source === "todoist") {
      if (sawWaiting.current) setToast(null);
      return;
    }
    const t = window.setTimeout(() => setToast(null), UNDO_MS);
    return () => window.clearTimeout(t);
  }, [toast, waiting]);
  const undo = () => {
    const f = toast;
    if (!f?.task) return;
    setToast(null);
    setHold(null);
    if (waiting) today?.undoDone();
    if (f.task.source !== "todoist") p.undo(f.task);
    restore(f);
  };
  // Todoist said no: the task is back in the list, so it can't also be a dot on the day.
  const closing = today?.completingIds.join(",") ?? "";
  const refused = !!today?.error?.startsWith("Couldn't");
  useEffect(() => {
    if (!refused) return;
    const busy = closing.split(",");
    for (const f of recent.current.values()) {
      if (f.task?.source !== "todoist" || busy.includes(f.task.id) || !today?.ranked?.some((r) => r.task.id === f.task!.id)) continue;
      recent.current.delete(f.key);
      restore(f);
    }
  }, [refused, closing, today?.ranked]); // eslint-disable-line react-hooks/exhaustive-deps

  const crossed = p.crossed;
  const crossedPrompt = crossed && (
    <CrossedOffPrompt
      title={crossed.task.title}
      onDone={() => {
        crossed.done();
        // One Undo for both: the line in the notes and the task in Todoist.
        const line = [...recent.current.values()].find((f) => f.task?.source === "line" && f.task.ranked?.task.id === crossed.task.task.id);
        const { task, title } = crossed.task;
        setToast(
          line ?? {
            task: { key: `t:${task.id}`, source: "todoist", id: task.id, title, why: "", minutes: null, firstStep: "", steps: [], ranked: crossed.task },
            key: `t:${task.id}`,
            title,
            whole: true,
            place: day.places[`t:${task.id}`] ?? null,
            earlier: day.did.find((d) => d.key === `t:${task.id}`) ?? null,
          },
        );
      }}
      onDismiss={() => {
        update((d) => ({ ...d, asleep: d.asleep.filter((id) => id !== crossed.task.task.id) }));
        crossed.no();
      }}
    />
  );

  const toggleNotes = () => {
    if (quiet) setNotesOpen((o) => !o);
    else if (drawer === "notes") closeDrawer();
    else openDrawer("notes");
  };
  const loading = !!today && !ranked && !today.error;

  return (
    <div
      className="dt"
      ref={root}
      data-mode="home"
      data-notes={quiet && notesOpen ? "" : undefined}
      data-day={showDay ? "" : undefined}
    >
      {showDay && (
        <section className={`dt-col dt-day${drawer === "day" ? " is-open" : ""}`} aria-label="Your day" inert={!dayShown || whole}>
          <DayRail
            agenda={plan}
            now={now}
            did={day.did}
            hold={hold}
            connect={connect}
            habits={p.habits && <DayHabits habits={p.habits} onChange={p.onHabits} today={p.day} pendingIds={p.goneHabits} />}
            onWhole={openWhole}
            onClose={drawer === "day" ? closeDrawer : undefined}
          />
        </section>
      )}
      <Timer controlRef={p.timerRef} onTick={p.onTick} onFinish={p.onTimeUp}>
        {(t) => (
          <DotCore
            t={t}
            root={root}
            layer={layer}
            tasks={tasks}
            day={day}
            update={update}
            start={start}
            free={plan?.head ?? ""}
            then={plan?.then ?? ""}
            loading={loading}
            runsInto={(minutes) => runsInto(plan, now, minutes)}
            room={room}
            behind={whole}
            notices={
              <>
                {p.notices}
                {crossedPrompt}
                {today?.status && !today.status.todoist && (
                  <p className="dt-note">
                    Connect Todoist to see your tasks here.{" "}
                    <button type="button" onClick={p.onConnections}>
                      Open Settings
                    </button>
                  </p>
                )}
                {today?.errorMessage && today.status?.todoist && (
                  <p className="dt-note" role="status">
                    {today.errorMessage}
                    {today.retrying ? ". Trying again…" : "."}{" "}
                    <button type="button" onClick={() => void today.reload()}>
                      Retry
                    </button>
                  </p>
                )}
              </>
            }
            ask={asking && p.ask ? p.ask() : null}
            onAsk={p.ask ? () => setAsking((a) => !a) : null}
            onSettings={p.onSettings}
            notesOpen={notesOpen}
            onNotes={toggleNotes}
            onDay={showDay ? () => openDrawer("day") : null}
            onAllTasks={p.whole?.tasks ? (openWhole ?? null) : null}
            moves={{ on: today?.status?.claude === true, model: p.model }}
            onBegin={p.begin}
            onFinish={finished}
            onLeave={p.leave}
            onTick={(f, from) => {
              finished(f);
              requestAnimationFrame(() => land(f, from));
            }}
            onLand={land}
            onThought={p.thought}
            onAdd={async (text) => {
              if (!today || today.status?.todoist) return p.add(text);
              // The Today view is on but Todoist isn't connected: it stays here.
              update((d) => ({ ...d, typed: [...d.typed.filter((x) => x !== text), text] }));
              return { ok: true, note: "" };
            }}
            onMode={setMode}
          />
        )}
      </Timer>
      <aside className={`dt-col dt-notes${notesShown ? " is-open" : ""}`} aria-label="Notes" inert={!notesShown || whole} ref={notesCol}>
        {(quiet || drawer === "notes") && (
          <button type="button" className="iconbtn dt-col__x" aria-label="Close notes" onClick={toggleNotes}>
            <XIcon size={16} />
          </button>
        )}
        {p.notes}
        {!quiet && <DoThis host={notesCol} find={p.findLine} onTake={take} />}
      </aside>
      {p.whole && <DayPage open={whole} onClose={() => setWhole(false)} {...p.whole} calendar={p.whole.calendar && (() => p.whole!.calendar!(tasks[0]?.ranked ?? null))} />}
      <div className="dt-ghosts" ref={layer} aria-hidden="true" />
      <div className="dt-air" ref={air} aria-hidden="true" />
      {toast && <UndoToast message={`${toast.title.length > 40 ? `${toast.title.slice(0, 38)}…` : toast.title}: done`} actionLabel="Undo" onAction={undo} lifted={p.lifted} />}
    </div>
  );
}
