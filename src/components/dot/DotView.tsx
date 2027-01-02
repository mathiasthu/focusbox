import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type Ref } from "react";
import type { TodayState } from "../../hooks/useToday";
import { useDotDay } from "../../hooks/useDotDay";
import { agenda, runsInto } from "../../lib/dotAgenda";
import { arrange, buildDotTasks, toFront, type DotTask } from "../../lib/dotTasks";
import { bringBack, moveLines, oldLines } from "../../lib/dotDay";
import type { Habit } from "../../lib/habits";
import type { PickedLine } from "../../lib/pickedLines";
import type { VisibleTask } from "../../lib/taskMap";
import type { RankedTask } from "../../lib/todayRank";
import { CONNECT_WAITING } from "../../lib/todayBridge";
import { connectedSources } from "../../lib/calendarSources";
import { markKeysInside } from "../../lib/keysInside";
import CalendarNotices from "../CalendarNotices";
import type { Circle } from "../../lib/design";
import type { DayStyle } from "../../lib/todaySettings";
import CrossedOffPrompt from "../CrossedOffPrompt";
import Timer, { type TimerHandle } from "../Timer";
import UndoToast from "../UndoToast";
import { cleanReason } from "../UpNextCard";
import { XIcon } from "../icons";
import DayHabits from "./DayHabits";
import DayPage, { type WholeDay } from "./DayPage";
import DayRail from "./DayRail";
import DoThis, { type FoundLine } from "./DoThis";
import type { DriftGuard } from "./DriftOffer";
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
  dayStyle: DayStyle;
  circle: Circle;
  /** Local day key. */
  day: string;
  /** The lines of the notes picked with "Do this". */
  picked: PickedLine[];
  /** Focusbox's own list, empty while the tasks come from Todoist. */
  own: VisibleTask[];
  /** Todoist is connected (until that is read: it was the last time). */
  todoist: boolean;
  habits: Habit[] | null;
  onHabits: (next: Habit[]) => void;
  /** Deleted habits whose Undo is still on screen. */
  goneHabits: ReadonlySet<string>;
  /** The page with the whole day; null when there is nothing to show on it. */
  whole: WholeDay | null;
  notices: ReactNode;
  /** A line was crossed off that looks like a Todoist task that is still open. */
  crossed: { task: RankedTask; done: () => void; no: () => void } | null;
  /** Ask, with what to do when it is closed. */
  ask: ((close: () => void) => ReactNode) | null;
  onSettings: () => void;
  onConnections: () => void;
  /** Settings, at the iCloud fields. */
  onICloud: () => void;
  onConnectCalendar: () => void;
  connectNote: string | null;
  notes: ReactNode;
  /** A line of the notes that can be picked (open, whole, with words), by its element or null for the
   *  line with the cursor. */
  findLine: (line: Element | null) => FoundLine | null;
  /** Picks the line at this place, or gives the id it already has. */
  pickLine: (pos: number) => string | null;
  /** Only a note again. */
  unpickLine: (id: string) => void;
  /** Lines worked on before v0.2.64, by their words: gives them an id once. */
  adoptLines: (words: string[]) => Record<string, string>;
  /** Picks a line from outside (the button in the notes toolbar). */
  takeRef: MutableRefObject<((pos: number) => void) | null>;
  /** Something else sits at the bottom of the window. */
  lifted: boolean;
  begin: (t: DotTask | null) => void;
  finish: (t: DotTask) => void;
  undo: (t: DotTask) => void;
  leave: () => void;
  thought: (text: string) => void;
  /** The focus guard, where there is one. */
  guard: DriftGuard | null;
  add: (text: string) => Promise<Added>;
}

const UNDO_MS = 6000;
/** Below these widths the day, then the notes, are drawers (the same numbers as in dot.css). Below
 *  `LOW` the list shows one row; from `TALL` on two more, and it opens under the dot. */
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
  useEffect(() => (notesCol.current ? markKeysInside(notesCol.current) : undefined), []);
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
    return buildDotTasks({
      picked: p.picked.filter((l) => !l.done),
      ranked: ranked ?? [],
      three: threeIds ? threeIds.split(",") : [],
      own: p.own,
      typed: day.typed,
      asleep: day.asleep,
      why: (r) => cleanReason(r.reason) || r.task.project,
    });
  }, [p.picked, rankedKey, threeIds, raw, p.own, day.typed, day.asleep]); // eslint-disable-line react-hooks/exhaustive-deps
  // The task on top stays there when Claude's order comes in: nothing changes under your hand.
  const pinned = useRef<string | null>(null);
  if (waitingForClaude && !pinned.current && base[0]?.source === "todoist") pinned.current = base[0].key;
  const tasks = useMemo(() => {
    const pin = pinned.current && base[0]?.source === "todoist" ? [pinned.current] : [];
    return arrange(base, day.order.length ? day.order : pin);
  }, [base, day.order]);

  // Once: lines that were worked on before picks lived on the line itself.
  const adopt = p.adoptLines;
  useEffect(() => {
    const ids = adopt(oldLines(day));
    if (day.kept.length) update((d) => moveLines(d, ids));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** "Do this" on a line of the notes: it is the next task from now on. */
  const take = (pos: number) => {
    const id = p.pickLine(pos);
    if (!id) return;
    update((d) => ({ ...d, order: toFront(d.order.length ? d.order : tasks.map((t) => t.key), `l:${id}`) }));
    if (drawer === "notes") closeDrawer();
  };
  p.takeRef.current = take;

  p.startRef.current = (id, minutes) => {
    if (id === null) {
      const marked = p.picked.find((l) => l.focused && !l.done)?.id;
      start.current?.(tasks.find((t) => t.source === "line" && t.id === marked) ?? null, minutes);
      return;
    }
    const known = tasks.find((t) => t.key === `t:${id}`) ?? tasks.find((t) => t.ranked?.task.id === id);
    const task = raw?.find((t) => t.id === id);
    const r: RankedTask | null = today?.ranked?.find((x) => x.task.id === id) ?? (task ? { task, title: task.content, reason: "" } : null);
    start.current?.(
      known ?? (r ? { key: `t:${id}`, source: "todoist", id, title: r.title, why: "", minutes: r.task.minutes, ranked: r } : null),
      minutes,
    );
  };

  // ---- the day --------------------------------------------------------------------------
  const plan = useMemo(() => (today?.events ? agenda(today.events, now) : null), [today?.events, now]);
  const google = today?.status?.google;
  const icloud = today?.status?.icloud;
  const note = p.connectNote === CONNECT_WAITING ? "Finish signing in in your browser." : p.connectNote;
  const connect =
    today?.status && !connectedSources(today.status).length ? (
      <div className="dt-rail__connect">
        {google !== "unavailable" && (
          <button type="button" className="dt-quiet" onClick={p.onConnectCalendar}>
            {google === "reconnect" ? "Reconnect Google Calendar" : "Show Google Calendar here"}
          </button>
        )}
        <button type="button" className="dt-quiet" onClick={p.onICloud}>
          {icloud === "reconnect" ? "Sign in to iCloud again" : "Show iCloud Calendar here"}
        </button>
        {note && <small role="status">{note}</small>}
      </div>
    ) : today ? (
      <CalendarNotices today={today} className="dt-note" onConnect={p.onConnectCalendar} onICloud={p.onICloud} connectNote={note} />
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
  // What the plan or a switch takes away can't stay open: everything behind it would be dead to the
  // mouse, and it would be back on the screen by itself later.
  const canWhole = !!p.whole;
  const canAsk = !!p.ask;
  useEffect(() => {
    if (!canWhole) setWhole(false);
    if (!canAsk) setAsking(false);
    if (!showDay) setDrawer((d) => (d === "day" ? null : d));
  }, [canWhole, canAsk, showDay]);
  // A drawer closes like the classic one: Escape, or a press beside it.
  const opener = useRef<HTMLElement | null>(null);
  const openDrawer = (which: "day" | "notes") => {
    opener.current = document.activeElement as HTMLElement | null;
    setDrawer(which);
    // The keyboard goes along into it.
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`.dt-${which} [data-close]`)?.focus({ preventScroll: true }));
  };
  const closeDrawer = useCallback(() => {
    // Before its X goes: WebKit sends no blur for what is taken away, and the notes would stay marked.
    if (notesCol.current?.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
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
      if (!t?.closest?.(`.dt-${over ? "notes" : drawer}, .cal-card, .detail, .undo-toast, .modal-backdrop, .google-dialog, .habit__menu, .schedule-menu`)) closeDrawer();
    };
    window.addEventListener("keydown", key);
    document.addEventListener("pointerdown", down);
    return () => {
      window.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", down);
    };
  }, [floating, over, drawer, closeDrawer]);
  const wholeFrom = useRef<HTMLElement | null>(null);
  const openWhole = p.whole
    ? () => {
        wholeFrom.current = drawer ? opener.current : (document.activeElement as HTMLElement | null);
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
            task: { key: `t:${task.id}`, source: "todoist", id: task.id, title, why: "", minutes: null, ranked: crossed.task },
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
  // Without a calendar or Todoist the page holds the habits alone, and a calendar button would promise more.
  const habitsOnly = !!p.whole && !p.whole.calendar && !p.whole.tasks;
  const loading = !!today && p.todoist && !ranked && !today.error;

  return (
    <div
      className="dt"
      ref={root}
      data-mode="home"
      data-notes={quiet && notesOpen ? "" : undefined}
      data-day={showDay ? "" : undefined}
    >
      {showDay && (
        <section className={`dt-col dt-day${drawer === "day" ? " is-open is-drawer" : ""}`} aria-label="Your day" inert={!dayShown || whole}>
          <DayRail
            look={p.dayStyle}
            agenda={plan}
            now={now}
            did={day.did}
            hold={hold}
            connect={connect}
            habits={p.habits && <DayHabits habits={p.habits} onChange={p.onHabits} today={p.day} pendingIds={p.goneHabits} onWeeks={habitsOnly ? openWhole : undefined} />}
            onWhole={habitsOnly ? undefined : openWhole}
            onClose={drawer === "day" ? closeDrawer : undefined}
          />
        </section>
      )}
      <Timer controlRef={p.timerRef} onTick={p.onTick} onFinish={p.onTimeUp}>
        {(t) => (
          <DotCore
            t={t}
            circle={p.circle}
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
                {today?.status && !today.status.todoist && !today.status.todoistUnread && !tasks.length && (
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
            ask={
              asking && p.ask
                ? p.ask(() => {
                    setAsking(false);
                    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[data-ask]")?.focus({ preventScroll: true }));
                  })
                : null
            }
            onAsk={p.ask ? () => setAsking((a) => !a) : null}
            onSettings={p.onSettings}
            notesOpen={notesOpen}
            onNotes={toggleNotes}
            onDay={showDay ? () => openDrawer("day") : null}
            onAllTasks={p.whole?.tasks ? (openWhole ?? null) : null}
            onBegin={p.begin}
            onFinish={finished}
            onLeave={p.leave}
            onTick={(f, from) => {
              finished(f);
              requestAnimationFrame(() => land(f, from));
            }}
            onLand={land}
            onThought={p.thought}
            guard={p.guard}
            onAdd={p.add}
            onMode={setMode}
          />
        )}
      </Timer>
      <aside className={`dt-col dt-notes${notesShown ? " is-open" : ""}${drawer === "notes" ? " is-drawer" : ""}`} aria-label="Notes" inert={!notesShown || whole} ref={notesCol}>
        {(quiet || drawer === "notes") && (
          <button type="button" className="iconbtn dt-col__x" aria-label="Close notes" data-close onClick={toggleNotes}>
            <XIcon size={16} />
          </button>
        )}
        {p.notes}
        {!quiet && <DoThis host={notesCol} find={p.findLine} top={tasks[0]?.source === "line" ? tasks[0].id : null} onTake={take} onLeave={p.unpickLine} />}
      </aside>
      {p.whole && <DayPage open={whole} from={wholeFrom} onClose={() => setWhole(false)} {...p.whole} now={now} upNext={tasks[0]?.ranked ?? null} />}
      <div className="dt-ghosts" ref={layer} aria-hidden="true" />
      <div className="dt-air" ref={air} aria-hidden="true" />
      {toast && <UndoToast message={`${toast.title.length > 40 ? `${toast.title.slice(0, 38)}…` : toast.title}: done`} actionLabel="Undo" onAction={undo} lifted={p.lifted} />}
    </div>
  );
}
