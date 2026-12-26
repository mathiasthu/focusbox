import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import type { TimerView } from "../Timer";
import type { Circle } from "../../lib/design";
import { lengthWord, lowerFirst, minuteWord, timeWord } from "../../lib/dotDial";
import {
  addMove,
  cancelled,
  forget,
  logDid,
  nextMove,
  placeFor,
  rewrite,
  setPlace,
  settle,
  STEP_MAX,
  takeMoves,
  type Did,
  type DotDay,
  type Place,
} from "../../lib/dotDay";
import { planMinutes, stepBack, toFront, type DotTask } from "../../lib/dotTasks";
import { norm } from "../../lib/notesThree";
import { timeLabel } from "../../lib/todayCalendar";
import type { TodayModel } from "../../lib/todaySettings";
import { useDotMoves } from "../../hooks/useDotMoves";
import {
  ArrowLeftRightIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  CoffeeIcon,
  MessageSquareIcon,
  NotebookIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SettingsIcon,
} from "../icons";
import DotDial, { type Stage } from "./DotDial";
import Lengths from "./Lengths";
import { fadeCopy, glide, rise, rowTops, shoot, shuffle, type Shot } from "./motion";

export type Mode = "home" | "focus" | "timeup" | "done" | "break";

/** What the finished task needs to be brought back. */
export interface Finished {
  task: DotTask | null;
  key: string;
  title: string;
  whole: boolean;
  /** Its place, with the time worked just now, before it was forgotten. */
  place: Place | null;
  /** The dot it already had on the day (stopped earlier). */
  earlier: Did | null;
}

/** Starts a task the way the dot does, from anywhere (the start reminder, Ask). */
export type StartTask = (task: DotTask | null, minutes: number | null) => void;

interface Props {
  t: TimerView;
  /** How the button runs down (Settings > General). */
  circle: Circle;
  root: RefObject<HTMLDivElement | null>;
  /** Where leaving copies fade out. */
  layer: RefObject<HTMLDivElement | null>;
  tasks: DotTask[];
  day: DotDay;
  update: (change: (d: DotDay) => DotDay) => void;
  start: RefObject<StartTask | null>;
  /** The next thing to be at starts before a block of this length is over. */
  runsInto: (minutes: number) => { title: string; minutes: number } | null;
  /** "Free until 4:00" and "then Call with Sam", for the line at the bottom. */
  free: string;
  then: string;
  loading: boolean;
  notices: ReactNode;
  /** The Ask panel, while it is open. */
  ask: ReactNode;
  onAsk: (() => void) | null;
  onSettings: () => void;
  /** A low window shows one row less, a tall one more; the open list takes the dot's room unless it's tall. */
  room: { low: boolean; tall: boolean };
  /** The page with the whole day lies over it. */
  behind: boolean;
  notesOpen: boolean;
  onNotes: () => void;
  /** Narrow windows: the day and the notes are drawers. */
  onDay: (() => void) | null;
  onAllTasks: (() => void) | null;
  moves: { on: boolean; model: TodayModel };
  onBegin: (t: DotTask | null) => void;
  /** Finished, or stopped for now (`whole` says which). */
  onFinish: (f: Finished) => void;
  /** A break: the task leaves the clock but stays open. */
  onLeave: () => void;
  onTick: (f: Finished, from: DOMRect) => void;
  /** Back on the start screen; the dot flies from here to its place on the day. */
  onLand: (f: Finished, from: DOMRect) => void;
  onThought: (text: string) => void;
  onAdd: (text: string) => Promise<Added>;
  onMode: (m: Mode) => void;
}

/** What came of adding a task. Not ok: the words go back in the field. */
export interface Added {
  ok: boolean;
  note: string;
}

const BREAK_MINUTES = 5;
/** How long a move shows as ticked before the next one takes its place. */
const TICK_MS = 380;
const DONE_MS = 1500;
const STOP_MS = 2300;
/** Before this a start was a slip: "Cancel" goes back as if nothing happened. */
const SLIP_MS = 60_000;
/** Time after the block still counts, but a forgotten clock doesn't become a day of work. */
const MOST_EXTRA_MS = 60 * 60_000;

interface Run {
  task: DotTask | null;
  kind: "task" | "break";
  /** Worked in earlier blocks of this same run. */
  beforeMs: number;
}

/** What makes room for Ask, and what comes back after it. */
const AROUND = [".dt-next", ".dt-links", ".dt-long", ".dt-read .dt-sub"];

export default function DotCore(props: Props) {
  const { t, root, layer, tasks, day, update } = props;
  const [run, setRun] = useState<Run | null>(null);
  const [ended, setEnded] = useState<(Finished & { minutes: number }) | null>(null);
  const [plan, setPlan] = useState(10);
  const [ticked, setTicked] = useState(false);
  const [editing, setEditing] = useState(false);
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [addNote, setAddNote] = useState("");
  const [saving, setSaving] = useState(false);
  /** Moves arrived for the task on the start screen while it was being read: they show small first,
   *  so the big words and the button stay put. */
  const [shy, setShy] = useState<string | null>(null);
  const [thought, setThought] = useState("");
  const [another, setAnother] = useState("");
  const [typed, setTyped] = useState("");
  const [kept, setKept] = useState(false);
  const [, beat] = useState(0);
  const overSince = useRef(0);
  const later = useRef<number[]>([]);
  const landing = useRef(0);
  const core = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const flight = useRef<{ f: Finished; from: DOMRect } | null>(null);

  const live: Run | null = t.status === "set timer" ? null : (run ?? { task: null, kind: "task", beforeMs: 0 });
  const mode: Mode = ended
    ? "done"
    : t.status === "set timer"
      ? "home"
      : live?.kind === "break"
        ? "break"
        : t.status === "time's up"
          ? "timeup"
          : "focus";
  const front = tasks[0] ?? null;
  const task = mode === "home" ? front : (live?.task ?? null);
  const place = task ? placeFor(day, task) : null;

  // ---- the clock ----------------------------------------------------------------------
  const over = t.status === "time's up";
  if (over && !overSince.current) overSince.current = Date.now();
  if (!over) overSince.current = 0;
  const extraMs = over ? Math.min(MOST_EXTRA_MS, Date.now() - overSince.current) : 0;
  const workedMs = t.status === "set timer" ? 0 : (live?.beforeMs ?? 0) + t.durationMs - t.remainingMs + extraMs;
  useEffect(() => {
    if (!over) return;
    const i = window.setInterval(() => beat((n) => n + 1), 10_000);
    return () => window.clearInterval(i);
  }, [over]);
  // Idle again, whoever did it: the run is over. Stopped from outside: the time so far counts.
  useEffect(() => {
    if (t.status !== "set timer") return;
    setRun(null);
    update(settle);
  }, [t.status, update]);
  // While a task is on the clock its time is saved every minute, and when it is paused.
  const saveTime = useRef(() => {});
  saveTime.current = () => {
    if (!task || !place || live?.kind !== "task" || mode === "home" || mode === "done" || workedMs < 1000) return;
    update((d) => ({ ...d, live: { key: task.key, title: task.title, spentMs: place.spentMs + workedMs, at: Date.now() } }));
  };
  const onTask = mode === "focus" || mode === "timeup";
  useEffect(() => {
    if (!onTask) return;
    saveTime.current();
    const i = window.setInterval(() => saveTime.current(), 60_000);
    return () => window.clearInterval(i);
  }, [onTask, t.status]);
  useEffect(
    () => () => {
      later.current.forEach(window.clearTimeout);
      window.clearTimeout(landing.current);
    },
    [],
  );
  const after = (ms: number, fn: () => void) => {
    later.current.push(window.setTimeout(fn, ms));
  };

  // The dot starts at the task's own length; picking another length lasts until the task changes.
  const frontKey = front?.key ?? "";
  const frontMinutes = front?.minutes ?? null;
  const picked = useRef(false);
  useEffect(() => {
    picked.current = false;
    setEditing(false);
    setShy(null);
  }, [frontKey]);
  useEffect(() => {
    if (mode !== "home") setShy(null);
  }, [mode]);
  useEffect(() => {
    if (!picked.current) setPlan(planMinutes(frontMinutes));
  }, [frontKey, frontMinutes]);
  const choose = (m: number) => {
    picked.current = true;
    setPlan(m);
  };

  // ---- moves --------------------------------------------------------------------------
  const moves = place?.steps ?? [];
  const keepGoing = !!place?.open && moves.length > 0;
  const at = keepGoing ? moves.length : (place?.step ?? 0);
  // Words being typed on an empty start screen are never swept away by tasks that load meanwhile.
  const asking = mode === "home" && (!task || !!typed.trim());
  const waiting = asking && props.loading && !typed;
  const small = mode === "home" && !!task && shy === task.key && moves[at] ? moves[at] : "";
  const big = waiting
    ? "Getting your tasks…"
    : asking
      ? "What do you want to do?"
      : !task
        ? "Just this, for now."
        : small
          ? task.title
    : keepGoing
      ? mode === "home"
        ? "Pick it up again"
        : "Good. Keep going."
      : (moves[at] ?? task.title);
  const own = !!task && !small && !keepGoing && moves.length > 0 && moves[at] !== task.title;
  const name = !task || asking ? "" : own || keepGoing ? task.title : mode === "focus" ? "Right now" : task.source === "line" ? "Next up, from your notes" : "Next up";
  /** Moves are still on their way: the button must not change its meaning when they arrive. */
  const wanted = !!task && !!place && !place.asked && task.steps.length === 0 && task.source !== "typed" && moves.length < 2;
  const pending = wanted && props.moves.on;
  // The last move finishes the task: when it has several, or when the task itself is the move.
  const last = !!task && !keepGoing && ((moves.length === 0 && !pending) || (moves.length > 1 && at === moves.length - 1));
  const then = !keepGoing && moves[at + 1] ? `Then ${lowerFirst(moves[at + 1])}` : "";
  const change = (key: string, fn: (p: Place) => Place, from: DotTask) => update((d) => setPlace(d, key, fn(placeFor(d, from)), Date.now()));

  useDotMoves({
    on: props.moves.on && !asking && (mode === "home" || mode === "focus"),
    model: props.moves.model,
    task,
    first: moves[0] ?? "",
    // The start screen only needs the first move; the rest is asked for once the clock runs.
    wanted: wanted && (mode === "focus" || moves.length === 0),
    running: mode === "focus",
    onMoves: (key, found) => {
      const target = task?.key === key ? task : tasks.find((x) => x.key === key);
      if (!target) return;
      if (mode === "home" && task?.key === key && moves.length === 0 && found.length) setShy(key);
      change(key, (p) => takeMoves(p, found), target);
    },
  });

  // ---- what the buttons do --------------------------------------------------------------
  /** The time worked in this run, added to what the task already had. */
  const banked = (): Place | null => (task && place && live?.kind === "task" && mode !== "home" ? { ...place, spentMs: place.spentMs + workedMs } : null);
  function begin(what: DotTask | null, minutes = plan) {
    window.clearTimeout(landing.current);
    setEnded(null);
    setTicked(false);
    setMore(false);
    setTyped("");
    const left = banked();
    update((d) => {
      const { live: _live, ...rest } = d;
      let next: DotDay = left && task && task.key !== what?.key ? setPlace(rest, task.key, left, Date.now()) : rest;
      // What you start stays on top, also when the start came from somewhere else.
      if (what) next = { ...next, order: toFront(next.order.length ? next.order : tasks.map((x) => x.key), what.key) };
      return next;
    });
    setRun({ task: what, kind: "task", beforeMs: 0 });
    props.onBegin(what);
    t.run(minutes);
  }
  props.start.current = (what, minutes) => begin(what, minutes && minutes > 0 ? minutes : planMinutes(what?.minutes ?? null));
  function press() {
    if (mode === "timeup") return root.current?.querySelector<HTMLElement>("[data-main]")?.focus();
    if (mode === "home") {
      if (waiting) return;
      const words = typed.replace(/\s+/g, " ").trim();
      if (!words) return begin(task);
      const id = norm(words);
      update((d) => ({ ...d, typed: [words, ...d.typed.filter((x) => norm(x) !== id)] }));
      return begin({ key: `x:${id}`, source: "typed", id, title: words, why: "", minutes: null, firstStep: "", steps: [], ranked: null }, task ? 10 : plan);
    }
    if (mode === "focus") return t.status === "paused" ? t.resume() : t.pause();
    if (mode === "break") back();
  }
  function did() {
    if (!task || ticked) return;
    if (last) return finish(true);
    setTicked(true);
    const target = task;
    after(TICK_MS, () => {
      setTicked(false);
      change(target.key, (p) => nextMove(p, target.title), target);
    });
  }
  function finish(whole: boolean) {
    if (ended || mode === "home" || mode === "break") return;
    const now = Date.now();
    const spent = (place?.spentMs ?? 0) + workedMs;
    const minutes = Math.max(1, Math.round(spent / 60_000));
    const f: Finished & { minutes: number } = {
      task,
      key: task?.key ?? `f:${now}`,
      title: task?.title ?? "Focus time",
      whole: whole || !task,
      place: banked(),
      earlier: day.did.find((d) => d.key === task?.key) ?? null,
      minutes,
    };
    props.onFinish(f);
    update((day) => {
      const { live: _live, ...d } = day;
      let next: DotDay = d;
      if (task && whole) {
        next = forget(d, task.key);
        if (task.source === "line" && task.ranked) next = { ...next, asleep: [...next.asleep, task.ranked.task.id] };
      } else if (task) {
        next = setPlace(d, task.key, { ...placeFor(d, task), spentMs: spent }, now);
        next = { ...next, order: toFront(next.order.length ? next.order : tasks.map((x) => x.key), task.key) };
      }
      return logDid(next, { key: f.key, title: f.title, at: now, minutes, half: !f.whole });
    });
    setTicked(false);
    setEnded(f);
    t.clear();
    landing.current = window.setTimeout(() => {
      const dot = root.current?.querySelector(".dt-dot")?.getBoundingClientRect();
      if (dot) flight.current = { f, from: dot };
      setEnded(null);
    }, whole ? DONE_MS : STOP_MS);
  }
  function cancel() {
    if (ended || mode !== "focus") return;
    setTicked(false);
    update(cancelled); // before the clock stops, or the time would be counted after all
    props.onLeave();
    t.clear();
  }
  function moreTime(m: number) {
    setRun({ task, kind: "task", beforeMs: workedMs });
    t.run(m);
  }
  function rest() {
    setRun({ task: null, kind: "break", beforeMs: 0 });
    setMore(false);
    props.onLeave();
    t.run(BREAK_MINUTES);
  }
  function back() {
    t.clear();
  }
  function reorder(keys: string[]) {
    const tops = rowTops(list.current);
    update((d) => ({ ...d, order: keys }));
    requestAnimationFrame(() => {
      shuffle(list.current, tops);
      rise(root.current?.querySelector('[data-s="now"] b'), 0, 8);
    });
  }
  const order = tasks.map((x) => x.key);
  function tickOff(x: DotTask, from: DOMRect) {
    const p = placeFor(day, x);
    const f: Finished = { task: x, key: x.key, title: x.title, whole: true, place: p, earlier: day.did.find((d) => d.key === x.key) ?? null };
    const tops = rowTops(list.current);
    props.onTick(f, from);
    const linked = x.source === "line" ? x.ranked?.task.id : undefined;
    update((d) => logDid({ ...forget(d, x.key), asleep: linked ? [...d.asleep, linked] : d.asleep }, { key: x.key, title: x.title, at: Date.now(), minutes: Math.round(p.spentMs / 60_000), half: false }));
    requestAnimationFrame(() => shuffle(list.current, tops));
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    const text = adding?.trim() ?? "";
    if (saving) return;
    if (!text) return setAdding(null);
    // The words stay in the field until they are really saved somewhere.
    setSaving(true);
    setAddNote("Adding…");
    const r = await props.onAdd(text);
    setSaving(false);
    setAddNote(r.note);
    setAdding((now) => (r.ok ? (now === null ? null : "") : text));
    if (r.ok) after(4000, () => setAddNote((n) => (n === r.note ? "" : n)));
  }
  function park(e: FormEvent) {
    e.preventDefault();
    if (!thought.trim()) return;
    props.onThought(thought);
    setThought("");
    setKept(true);
    after(2600, () => setKept(false));
  }

  // ---- movement: remember where things are, let React draw, glide ------------------------
  const pane = mode === "home" || mode === "focus" ? "work" : mode;
  const chat = mode === "home" && !!props.ask;
  const seen = useRef<{ mode: Mode | null; pane: string; at: string; chat: boolean }>({ mode: null, pane: "", at: "", chat: false });
  const moment = `${mode}|${mode === "focus" ? `${at}${big}` : ""}|${props.notesOpen}|${chat}`;
  const before = useRef<{ shots: Map<string, Shot>; copies: ((() => void) | null)[] } | null>(null);
  if (seen.current.mode !== null && seen.current.at !== moment) {
    const r = root.current;
    // Ask comes or goes: it swaps places with the list and the small things around the dot.
    const leaves = pane !== seen.current.pane ? [".dt-pane"] : mode === "home" && chat !== seen.current.chat ? AROUND : [];
    before.current = {
      shots: shoot(r),
      copies: leaves.map((s) => fadeCopy(layer.current, r?.querySelector<HTMLElement>(`.dt-core ${s}`) ?? null, r)),
    };
  }
  const { onMode, onLand } = props;
  useLayoutEffect(() => {
    const r = root.current;
    const was = seen.current;
    const b = before.current;
    before.current = null;
    seen.current = { mode, pane, at: moment, chat };
    if (r) r.dataset.mode = mode;
    if (was.mode === null) return onMode(mode);
    if (!r || !b) return;
    b.copies.forEach((show) => show?.());
    const lands = was.mode === "done" && mode === "home";
    const q = <T extends Element = Element>(s: string) => r.querySelector<T>(s);
    const swaps = was.mode === mode && mode === "home" && was.chat !== chat;
    // The dot has its own spring for a new length. Here it glides as one with the words.
    const dot = swaps ? q<HTMLElement>(".dt-dot") : null;
    if (dot) dot.style.transition = "none";
    glide(r, b.shots, lands);
    if (dot) {
      dot.getBoundingClientRect();
      dot.style.transition = "";
    }
    if (swaps) {
      rise(q(".dt-next"), chat ? 60 : 140);
      rise(q(".dt-links"), 120);
      rise(q(".dt-long"), 160, 0);
      rise(q(".dt-read .dt-sub"), 120, 6);
    }
    if (was.mode !== mode) {
      onMode(mode);
      const wait = lands ? 640 : 0;
      if (pane !== was.pane) rise(q(".dt-pane"), lands ? 700 : 110);
      if (mode === "home") {
        rise(q(".dt-long"), 160 + wait, 0);
        rise(q(".dt-links"), 160 + wait);
        rise(q(".dt-next"), 220 + wait);
        if (lands) q(".dt-dot")?.animate([{ transform: "scale(0.6)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 320, delay: 700, easing: "cubic-bezier(0.23, 1, 0.32, 1)", fill: "backwards" });
      }
      if (was.mode === "home" && mode === "focus") {
        rise(q('[data-s="next"]'), 240);
        rise(q('[data-s="done"]'), 220);
        rise(q(".dt-acts"), 240);
      }
      if ((mode === "focus" || mode === "timeup") && was.mode !== "focus" && was.mode !== "timeup") rise(q(".dt-foot"), 280);
      if (mode === "done" && ended?.whole) {
        q(".dt-dot")?.animate([{ transform: "none" }, { transform: "scale(0.93)", offset: 0.26 }, { transform: "scale(1.045)", offset: 0.62 }, { transform: "none" }], { duration: 520, delay: 60, easing: "ease-out" });
      }
    } else if (mode === "focus" && was.at !== moment) {
      rise(q('[data-s="next"]'), 120, 6);
    }
    const fl = flight.current;
    if (lands && fl) {
      flight.current = null;
      onLand(fl.f, fl.from);
    }
  });

  // The button that was pressed is often gone a moment later. If the keyboard was in here, it goes on
  // from the next sensible place instead of starting at the top of the page.
  const inside = useRef(false);
  useEffect(() => {
    const focus = (e: FocusEvent) => {
      inside.current = !!core.current?.contains(e.target as Element);
    };
    const press = () => {
      inside.current = false; // the mouse is in charge; a click that focuses something sets it again
    };
    document.addEventListener("focusin", focus);
    document.addEventListener("pointerdown", press, true);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("pointerdown", press, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (!inside.current || (document.activeElement && document.activeElement !== document.body)) return;
    core.current?.querySelector<HTMLElement>("[data-main], .dt-hold .dt-dot")?.focus({ preventScroll: true });
  });

  // ---- drawing --------------------------------------------------------------------------
  const left = Math.max(0, Math.ceil(t.remainingMs / 60_000));
  const until = timeLabel(Date.now() + t.remainingMs);
  const extra = Math.floor(extraMs / 60_000);
  const block = Math.round(t.durationMs / 60_000);
  const unit = (n: number) => (n === 1 ? "minute" : "minutes");
  /** From an hour on the dot says hours, as the button did. */
  const number = (n: number) => (n < 60 ? <b>{n}</b> : <b className="dt-word">{n % 60 ? `${Math.floor(n / 60)} h ${n % 60}` : lengthWord(n)}</b>);
  const dial: { stage: Stage; label: string; text: ReactNode } =
    mode === "home"
      ? { stage: "full", label: `Start ${minuteWord(plan)}`, text: <><b className="dt-word">Start</b><span>{plan > 60 ? lengthWord(plan) : minuteWord(plan)}</span></> }
      : mode === "focus"
        ? t.status === "paused"
          ? { stage: "run", label: `${minuteWord(left)} left. Carry on`, text: <>{number(left)}<span>Paused</span><small>press to carry on</small></> }
          : { stage: "run", label: `${minuteWord(left)} left. Pause`, text: <>{number(left)}<span>{left < 60 ? `${unit(left)} left` : "left"}</span><small>until {until}</small></> }
        : mode === "timeup"
          ? { stage: "over", label: extra ? `Time's up. ${minuteWord(extra)} extra` : `Time's up after ${minuteWord(block)}`, text: extra ? <><b>+{extra}</b><span>{unit(extra)} extra</span></> : <>{number(block)}{block < 60 && <span>{unit(block)}</span>}</> }
          : mode === "break"
            ? over
              ? { stage: "full", label: "I'm back", text: <b className="dt-word">Back?</b> }
              : { stage: "run", label: `Break, ${minuteWord(left)} left. I'm back`, text: <><b>{left}</b><span>{unit(left)}</span><small>back at {until}</small></> }
            : { stage: ended?.whole ? "full" : "half", label: "Done", text: null };

  const fit = big.length > 70 ? 0.5 : big.length > 34 ? 0.68 : 1;
  const shown = props.room.low ? 2 : props.room.tall ? 5 : 3;
  const rows = tasks.slice(1, shown);
  const rest2 = tasks.slice(shown);
  // Ask, or the whole list, takes the dot's room when there isn't enough for both: the dot moves up
  // beside the title.
  const compact = mode === "home" && (!!props.ask || (more && !props.room.tall));
  const into = mode === "home" ? props.runsInto(plan) : null;

  return (
    <section className={`dt-core${compact ? " dt-core--compact" : ""}`} aria-label="Focus" ref={core} inert={props.behind}>
      <div className="dt-corner">
        {props.onAsk && (
          <button type="button" className="iconbtn" data-ask aria-label="Ask Focusbox" title="Ask Focusbox" aria-pressed={!!props.ask} onClick={props.onAsk}>
            <MessageSquareIcon size={18} />
          </button>
        )}
        <button type="button" className="iconbtn" aria-label="Settings" title="Settings" onClick={props.onSettings}>
          <SettingsIcon size={18} />
        </button>
      </div>

      <div className="dt-read">
        {pane === "work" && (
          <div className={`dt-pane${mode === "focus" && at > 0 ? " dt-pane--went" : ""}`} key="work">
            <p className="dt-name" data-g="name">{name}</p>
            <ol className="dt-moves">
              {mode === "focus" && at > 0 && (
                <li key={at - 1} data-s="done">
                  <CheckIcon size={18} strokeWidth={2.2} />
                  <b data-g={`m${at - 1}`}><i>{moves[at - 1]}</i></b>
                </li>
              )}
              <li key={at} data-s="now" className={ticked ? "is-ticked" : undefined}>
                {editing && task ? (
                  <MoveEditor
                    text={keepGoing ? "" : (moves[at] ?? "")}
                    onDone={(text) => {
                      setEditing(false);
                      if (text) change(task.key, (p) => (p.open ? addMove(p, text) : rewrite(p, text)), task);
                    }}
                  />
                ) : (
                  <b data-g={`m${at}`} style={{ "--fit": fit } as React.CSSProperties}>
                    <i>{big}</i>
                    {mode === "home" && task && !asking && !small && task.steps.length === 0 && (
                      <button type="button" className="dt-pencil" aria-label="Change the first move" title="Change the first move" onClick={() => setEditing(true)}>
                        <PencilIcon size={16} />
                      </button>
                    )}
                  </b>
                )}
              </li>
              {mode === "focus" && then && (
                <li key={at + 1} data-s="next">
                  <b data-g={`m${at + 1}`}><i>{then}</i></b>
                </li>
              )}
            </ol>
            {mode === "home" && task && !asking && (
              <p className="dt-sub">
                {small ? `First: ${lowerFirst(small)}` : place && (place.step > 0 || place.open || place.spentMs > 0) ? "You stopped here. It kept your place." : task.why || "Just this one first."}
              </p>
            )}
            {asking && !waiting && (
              <form
                className="dt-sub dt-ask"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (typed.trim()) press();
                }}
              >
                <label className="visually-hidden" htmlFor="dt-typed">One thing you want to do</label>
                <input id="dt-typed" value={typed} maxLength={STEP_MAX} autoComplete="off" placeholder="One thing is enough" onChange={(e) => setTyped(e.target.value)} />
              </form>
            )}
            {mode === "focus" && (
              <div className="dt-acts" data-g="acts">
                {task && !keepGoing && (
                  <button type="button" className="dt-btn" data-main onClick={did}>
                    <CheckIcon size={18} /> {last ? "Did it, all done" : "Did it"}
                  </button>
                )}
                {task && keepGoing && (
                  <form
                    className="dt-pill dt-pill--more"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!another.trim()) return;
                      change(task.key, (p) => addMove(p, another), task);
                      setAnother("");
                    }}
                  >
                    <label className="visually-hidden" htmlFor="dt-another">Another small move</label>
                    <input id="dt-another" data-main value={another} maxLength={STEP_MAX} autoComplete="off" placeholder="Another small move? Type it" onChange={(e) => setAnother(e.target.value)} />
                    <button type="submit">Add</button>
                  </form>
                )}
                <button type="button" className="dt-quiet" onClick={t.status === "paused" ? t.resume : t.pause}>
                  {t.status === "paused" ? <PlayIcon size={17} /> : <PauseIcon size={17} />}
                  {t.status === "paused" ? "Carry on" : "Pause"}
                </button>
                {/* One button for done: "Did it" goes from move to move. All of it at once only when
                    there is no move left, or behind Pause when several are. */}
                {task && (keepGoing || (t.status === "paused" && moves.length > 1 && !last)) && (
                  <button type="button" className="dt-quiet" onClick={() => finish(true)}>
                    {keepGoing ? "Finish the task" : "Finish the whole task"}
                  </button>
                )}
                {workedMs < SLIP_MS ? (
                  <button type="button" className="dt-quiet" title="Back to the start screen. This start won't count" onClick={cancel}>
                    Cancel
                  </button>
                ) : (
                  <button type="button" className="dt-quiet" onClick={() => finish(!task)}>
                    {task ? "Stop here" : "I'm done"}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {mode === "timeup" && (
          <div className="dt-pane" key="timeup">
            <p className="dt-name">{task?.title ?? "Focus time"}</p>
            <h2 className="dt-big">That was {timeWord(block)}.</h2>
            <p className="dt-sub">Did you finish? If you're still going, just carry on.</p>
            <div className="dt-acts">
              <button type="button" className="dt-btn dt-btn--go" data-main onClick={() => finish(true)}>
                Yes, it's done
              </button>
              <div className="dt-more" role="group" aria-label="Keep going for more minutes">
                <span>Keep going for</span>
                {[5, 15, 25].map((m) => (
                  <button key={m} type="button" aria-label={`${m} more minutes`} onClick={() => moreTime(m)}>
                    {m}
                  </button>
                ))}
              </div>
              {task && (
                <button type="button" className="dt-quiet" onClick={() => finish(false)}>
                  Stop here
                </button>
              )}
            </div>
          </div>
        )}

        {mode === "done" && ended && (
          <div className="dt-pane" key="done" role="status">
            <p className="dt-name">{ended.title}</p>
            <h2 className="dt-big">{ended.whole ? "That one is done." : "Good place to stop."}</h2>
            <p className="dt-sub">
              {ended.whole ? `It took ${timeWord(ended.minutes)}.` : `You gave it ${timeWord(ended.minutes)}. It keeps your place.`}
            </p>
          </div>
        )}

        {mode === "break" && (
          <div className="dt-pane" key="break">
            <p className="dt-name">Break</p>
            <h2 className="dt-big">{over ? "Ready when you are." : "Stand up for a bit."}</h2>
            <p className="dt-sub">
              {over ? "" : "Water, window, stretch. "}
              {front ? `${over ? "Next" : "When you're back"}: ${lowerFirst(placeFor(day, front).steps[placeFor(day, front).step] ?? front.title)}.` : ""}
            </p>
            <div className="dt-acts">
              <button type="button" className="dt-btn" data-main onClick={back}>
                I'm back
              </button>
              <button type="button" className="dt-quiet" onClick={() => t.extend(5)}>
                5 minutes longer
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="dt-hold">
        <DotDial
          look={props.circle}
          stage={dial.stage}
          total={t.durationMs}
          left={t.remainingMs}
          going={t.status === "focusing"}
          tone={mode === "break" || mode === "done" ? "green" : "clay"}
          ticked={mode === "done" && !!ended?.whole}
          over={mode === "timeup" ? extraMs / 1_800_000 : null}
          label={dial.label}
          hint={mode === "focus" ? (t.status === "paused" ? "Carry on" : "Press to pause") : undefined}
          off={mode === "timeup" || mode === "done" || waiting}
          onPress={press}
          minutes={mode === "home" ? plan : null}
          onMinutes={choose}
        >
          {dial.text}
        </DotDial>
        {mode === "home" && (
          <div className="dt-long">
            <Lengths plan={plan} onChoose={choose} />
            {into && (
              <p className="dt-soon">
                <CalendarIcon size={15} /> {into.title} starts in {timeWord(into.minutes)}
              </p>
            )}
          </div>
        )}
      </div>

      {mode === "home" && (
        <>
          <div className="dt-links">
            {tasks.length > 1 && (
              <button type="button" className="dt-quiet" onClick={() => reorder(stepBack(order))}>
                <ArrowLeftRightIcon size={17} /> Something else
              </button>
            )}
            {day.did.length > 0 && (
              <button type="button" className="dt-quiet" onClick={rest}>
                <CoffeeIcon size={17} /> Take a break first
              </button>
            )}
            {props.onDay && (
              <button type="button" className="dt-quiet dt-narrow" onClick={props.onDay}>
                <CalendarIcon size={17} /> {props.free || "Your day"}
              </button>
            )}
            <button type="button" className="dt-quiet dt-slim" onClick={props.onNotes}>
              <NotebookIcon size={17} /> Notes
            </button>
          </div>
          <div className={`dt-next${more ? " dt-next--more" : ""}${props.ask ? " dt-next--ask" : ""}`}>
            {props.notices}
            {props.ask ?? (
              <>
                <ul ref={list}>
                  {[...rows, ...(more ? rest2 : [])].map((x) => (
                    <TaskRow key={x.key} task={x} onPick={() => reorder(toFront(order, x.key))} onTick={(from) => tickOff(x, from)} />
                  ))}
                </ul>
                <div className="dt-next__foot">
                  {addNote && (
                    <p className="dt-note" role="status">
                      {addNote}
                    </p>
                  )}
                  {adding !== null ? (
                    <form onSubmit={(e) => void add(e)}>
                      <label className="visually-hidden" htmlFor="dt-add">New task</label>
                      <input
                        id="dt-add"
                        autoFocus
                        value={adding}
                        readOnly={saving}
                        maxLength={300}
                        autoComplete="off"
                        placeholder="New task, then Enter"
                        onChange={(e) => setAdding(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== "Escape" || saving) return;
                          setAdding(null);
                          setAddNote("");
                        }}
                        onBlur={() => {
                          if (adding.trim()) return; // half a task stays where it is
                          setAdding(null);
                          setAddNote("");
                        }}
                      />
                    </form>
                  ) : (
                    <>
                      {rest2.length > 0 ? (
                        <button
                          type="button"
                          className="dt-quiet"
                          aria-expanded={more}
                          onClick={() => {
                            const tops = rowTops(list.current);
                            setMore(!more);
                            requestAnimationFrame(() => shuffle(list.current, tops));
                          }}
                        >
                          <ChevronDownIcon size={17} /> {more ? "Fewer" : `${rest2.length} more, for later`}
                        </button>
                      ) : (
                        <span />
                      )}
                      {props.onAllTasks && (more || rest2.length === 0) && (
                        <button type="button" className="dt-quiet" onClick={props.onAllTasks}>
                          All tasks
                        </button>
                      )}
                      <button type="button" className="dt-quiet" onClick={() => setAdding("")}>
                        <PlusIcon size={17} /> Add a task
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </>
      )}

      {(mode === "focus" || mode === "timeup") && (
        <div className="dt-foot">
          <form className="dt-pill dt-thought" onSubmit={park}>
            <label className="visually-hidden" htmlFor="dt-thought">Save a thought and carry on</label>
            <PencilIcon size={17} />
            <input id="dt-thought" value={thought} autoComplete="off" placeholder="A thought? Put it here and carry on" onChange={(e) => setThought(e.target.value)} />
            {thought.trim() && <button type="submit">Save</button>}
          </form>
          {props.free && (
            <span className="dt-foot__free">
              <b>{props.free}</b>
              {props.then && `, ${props.then}`}
            </span>
          )}
          <button type="button" className="dt-quiet" onClick={props.onNotes}>
            <NotebookIcon size={17} /> {kept ? "Kept in your notes" : props.notesOpen ? "Hide notes" : "Notes"}
          </button>
        </div>
      )}
    </section>
  );
}

function TaskRow({ task, onPick, onTick }: { task: DotTask; onPick: () => void; onTick: (from: DOMRect) => void }) {
  const [on, setOn] = useState(false);
  const tick = useRef<HTMLSpanElement>(null);
  // The tick shows for a moment before the row goes. By then a second row may have been ticked:
  // use what this row was last told to do, not what it was told at the click.
  const latest = useRef(onTick);
  latest.current = onTick;
  return (
    <li className="dt-row" data-row={task.key}>
      <button
        type="button"
        className="dt-row__tick"
        aria-label={`Tick off ${task.title}`}
        onClick={() => {
          if (on) return;
          setOn(true);
          window.setTimeout(() => latest.current(tick.current?.getBoundingClientRect() ?? new DOMRect()), 260);
        }}
      >
        <span ref={tick} className={on ? "is-on" : undefined}>
          <CheckIcon size={13} strokeWidth={2.6} />
        </span>
      </button>
      <button type="button" className="dt-row__pick" onClick={onPick}>
        <span>{task.title}</span>
        <small>
          <span>{task.minutes ? `${task.minutes} min` : ""}</span>
          <em>Do this now</em>
        </small>
      </button>
    </li>
  );
}

/** The first move, in place: Enter keeps it, Escape leaves it as it was. */
function MoveEditor({ text, onDone }: { text: string; onDone: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const fit = () => {
    const n = ref.current;
    if (!n) return;
    n.style.height = "0";
    n.style.height = `${n.scrollHeight}px`;
  };
  useLayoutEffect(() => {
    fit();
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  const end = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value.trim());
  };
  return (
    <textarea
      ref={ref}
      className="dt-edit"
      aria-label="The first move"
      defaultValue={text}
      rows={1}
      maxLength={STEP_MAX}
      placeholder="The very first move"
      onInput={fit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          end(e.currentTarget.value);
        } else if (e.key === "Escape") {
          e.stopPropagation();
          end("");
        }
      }}
      onBlur={(e) => end(e.currentTarget.value)}
    />
  );
}
