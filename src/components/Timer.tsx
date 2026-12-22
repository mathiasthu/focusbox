import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { nextTickDelay } from "../lib/timerTick";

/** What App can do to the timer from outside: exactly what the Start button does. */
export interface TimerHandle {
  /** Start from idle; returns false when the timer was already running or finished. */
  start: () => boolean;
  /** Set the timer to `minutes` and start it (Today view: Start on a task). Only from
   * idle, like start(); returns false when the timer is already running or finished. */
  startFor: (minutes: number) => boolean;
  /** Start nudge: start a fresh countdown of `minutes` (clamped like startFor) or, when null,
   * of the current duration. Returns false while the timer is running. With `keepTask` false
   * it first does what Reset does (onReset, plus onTimeUpReset when the timer ran out). With
   * `keepTask` true it calls neither, so the notes Focus line stays: it only starts a fresh
   * countdown from the finished state, like the extend buttons after a finish. */
  restart: (minutes: number | null, keepTask: boolean) => boolean;
  /** A fresh block in place of whatever the clock is doing, running or not, without telling
   * anyone (no onReset). Null = the current length. */
  begin: (minutes: number | null) => void;
  /** Hold the running countdown, like the Pause button. */
  pause: () => void;
  /** Back to idle at the set duration, without telling anyone (no onReset): the task it ran on
   * is finished, so its clock goes with it. */
  clear: () => void;
}

/** The countdown as the new look draws it (components/dot). The logic stays in this file. */
export interface TimerView {
  status: "set timer" | "focusing" | "paused" | "time's up";
  /** Length of this block and what is left of it, in milliseconds. */
  durationMs: number;
  remainingMs: number;
  /** A fresh block of `minutes`, from any state. */
  run: (minutes: number) => void;
  /** Carry on after a pause. */
  resume: () => void;
  pause: () => void;
  /** More time: longer while it runs, a new block once it ran out. */
  extend: (minutes: number) => void;
  /** Back to idle. */
  clear: () => void;
}

const PRESETS = [
  { label: "30", unit: "min", sec: 30 * 60 },
  { label: "1", unit: "h", sec: 60 * 60 },
  { label: "1.5", unit: "h", sec: 90 * 60 },
  { label: "2", unit: "h", sec: 120 * 60 },
];

// Offered once the timer finishes, to keep going for another short block.
const ADD_MINUTES = [5, 10, 15, 30];

const R = 92;
const CIRC = 2 * Math.PI * R;

function format(totalSec: number): string {
  const s = Math.max(0, totalSec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function clampInt(value: string, max: number): number {
  const n = parseInt(value.replace(/\D/g, ""), 10);
  if (Number.isNaN(n)) return 0;
  return Math.min(Math.max(n, 0), max);
}

interface Props {
  // Called when Reset is clicked after the timer has run out (the "time's up"
  // state). Drives the reset flow: clear marked tasks, return unmarked ones to
  // the notepad. A plain mid-session reset does NOT fire this.
  onTimeUpReset?: () => void;
  // Fired on EVERY user-initiated Reset click (mid-session or after time's up).
  onReset?: () => void;
  // Thin hook for the menubar tray: fired once per running tick (once a second)
  // and on every status change (start/pause/reset/finish). Callers
  // derive their own display string from (remainingMs, status) — the timer
  // itself stays unaware of the tray.
  onTick?: (remainingMs: number, status: string) => void;
  // Fired once each time the countdown reaches zero (including after an "+N min"
  // extension). Used for the optional end-of-timer chime; the timer itself stays
  // unaware of sound, same as it does with the tray.
  onFinish?: () => void;
  // Lets App start the countdown (the in-app "Start the timer for this task?" reminder)
  // through the same start() the Start button uses, so tray title, chime and the
  // backstop interval behave identically.
  controlRef?: Ref<TimerHandle>;
  // Text on the Start button. With the Today view on it reads "Start timer", so it can't
  // be mistaken for the Up next card's "Start task".
  startLabel?: string;
  /** Tooltip on that button. */
  startTitle?: string;
  /** Draws the timer instead of the dial and its buttons (the new look). */
  children?: (t: TimerView) => ReactNode;
}

export default function Timer({ onTimeUpReset, onReset, onTick, onFinish, controlRef, startLabel = "Start", startTitle, children }: Props) {
  const [durationSec, setDurationSec] = useState(30 * 60);
  // Remaining time in milliseconds — drives both the readout and the ring.
  const [remainingMs, setRemainingMs] = useState(30 * 60 * 1000);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  // Absolute wall-clock time (ms) the countdown should reach zero.
  const endRef = useRef(0);
  // The tick loop below only re-subscribes on `running`, so it would otherwise close
  // over the onFinish prop from the render that started the run.
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  // Guards against the rAF loop and the fallback interval below both noticing the
  // countdown ran out and firing onFinish twice for the same run.
  const firedRef = useRef(false);

  // Timestamp-driven countdown: compute remaining from a target end time, waking
  // just after each whole second (timerTick.ts) instead of on every animation frame.
  // Accurate (each wake re-reads the clock, so no drift) and nearly idle in between.
  useEffect(() => {
    if (!running) return;
    let tickTimer = 0;
    const finish = () => {
      if (firedRef.current) return;
      firedRef.current = true;
      setRemainingMs(0);
      setRunning(false);
      setFinished(true);
      onFinishRef.current?.();
    };
    const tick = () => {
      const remaining = endRef.current - Date.now();
      if (remaining <= 0) {
        finish();
        return;
      }
      setRemainingMs(remaining);
      tickTimer = window.setTimeout(tick, nextTickDelay(remaining));
    };
    tick();
    // Timeouts can be held back while the window is hidden, occluded, or the machine
    // is asleep. This interval is the backstop that makes the sound land when the time
    // is actually up, not whenever the window happens to wake; the firedRef guard
    // above is what stops this and the tick loop both firing onFinish.
    const interval = setInterval(() => {
      if (endRef.current - Date.now() <= 0) finish();
    }, 1000);
    return () => {
      window.clearTimeout(tickTimer);
      clearInterval(interval);
    };
  }, [running]);

  const durationMs = durationSec * 1000;
  // Edit mode only when stopped at the full set duration (fresh / reset).
  const editable = !running && !finished && remainingMs === durationMs;
  const fraction = durationMs > 0 ? Math.max(0, remainingMs / durationMs) : 0;
  const dashOffset = CIRC * (1 - fraction);
  const displaySec = Math.ceil(remainingMs / 1000);

  const status: TimerView["status"] = finished
    ? "time's up"
    : running
      ? "focusing"
      : remainingMs !== durationMs
        ? "paused"
        : "set timer";

  // Report every tick + status change to the caller (menubar tray display).
  useEffect(() => {
    onTick?.(remainingMs, status);
  }, [remainingMs, status, onTick]);

  function setDuration(sec: number) {
    const safe = Math.max(0, sec);
    setDurationSec(safe);
    setRemainingMs(safe * 1000);
    setFinished(false);
  }

  function onEditField(part: "min" | "sec", raw: string) {
    const mins = part === "min" ? clampInt(raw, 999) : Math.floor(durationSec / 60);
    const secs = part === "sec" ? clampInt(raw, 59) : durationSec % 60;
    setDuration(mins * 60 + secs);
  }

  function start() {
    if (remainingMs <= 0) return;
    endRef.current = Date.now() + remainingMs;
    firedRef.current = false;
    setFinished(false);
    setRunning(true);
  }
  function pause() {
    // The last tick may be up to a second old: freeze on the exact time left.
    setRemainingMs(Math.max(0, endRef.current - Date.now()));
    setRunning(false);
  }
  // Only from idle, like the Start button (which only shows when not running/finished).
  const startRef = useRef<() => boolean>(() => false);
  startRef.current = () => {
    if (running || finished || remainingMs <= 0) return false;
    start();
    return true;
  };
  const startForRef = useRef<(minutes: number) => boolean>(() => false);
  startForRef.current = (minutes: number) => {
    if (running || finished) return false;
    const sec = Math.round(Math.min(999, Math.max(1, minutes)) * 60);
    setDurationSec(sec);
    setRemainingMs(sec * 1000);
    endRef.current = Date.now() + sec * 1000;
    firedRef.current = false;
    setFinished(false);
    setRunning(true);
    return true;
  };
  // Reads `finished`, `durationSec` and the callbacks of the latest render. It sets every
  // piece of state itself instead of calling reset() then start(), which would read stale state.
  const restartRef = useRef<(minutes: number | null, keepTask: boolean) => boolean>(() => false);
  restartRef.current = (minutes: number | null, keepTask: boolean) => {
    if (running) return false;
    const wasFinished = finished;
    const sec = minutes === null ? durationSec : Math.round(Math.min(999, Math.max(1, minutes)) * 60);
    if (sec <= 0) return false;
    if (!keepTask) {
      onReset?.();
      if (wasFinished) onTimeUpReset?.();
    }
    setDurationSec(sec);
    setRemainingMs(sec * 1000);
    endRef.current = Date.now() + sec * 1000;
    firedRef.current = false;
    setFinished(false);
    setRunning(true);
    return true;
  };
  useImperativeHandle(
    controlRef,
    () => ({
      start: () => startRef.current(),
      startFor: (m: number) => startForRef.current(m),
      restart: (m: number | null, keepTask: boolean) => restartRef.current(m, keepTask),
      begin: (m: number | null) => beginRef.current(m),
      pause: () => pauseRef.current(),
      clear: () => clearRef.current(),
    }),
    [],
  );
  const beginRef = useRef<(minutes: number | null) => void>(() => {});
  beginRef.current = (minutes: number | null) => {
    const sec = minutes === null ? durationSec : Math.round(Math.min(999, Math.max(1, minutes)) * 60);
    if (sec > 0) addTime(sec);
  };
  const pauseRef = useRef(() => {});
  pauseRef.current = () => {
    if (running) pause();
  };
  const clearRef = useRef(() => {});
  clearRef.current = clear;
  function clear() {
    setRunning(false);
    setFinished(false);
    setRemainingMs(durationMs);
  }
  function reset() {
    const wasFinished = finished;
    setRunning(false);
    setFinished(false);
    setRemainingMs(durationMs);
    onReset?.();
    // Only the end-of-session reset triggers the task → notepad flow.
    if (wasFinished) onTimeUpReset?.();
  }
  // Extend after finishing: start a fresh countdown of `sec` right away so the
  // ring refills and depletes over the new block.
  function addTime(sec: number) {
    setDurationSec(sec);
    setRemainingMs(sec * 1000);
    setFinished(false);
    endRef.current = Date.now() + sec * 1000;
    firedRef.current = false;
    setRunning(true);
  }

  if (children) {
    const block = (minutes: number) => Math.round(Math.min(999, Math.max(1, minutes)) * 60);
    return children({
      status,
      durationMs,
      remainingMs,
      run: (minutes) => addTime(block(minutes)),
      resume: start,
      pause,
      extend: (minutes) => {
        if (!running) return addTime(block(minutes));
        endRef.current += minutes * 60_000;
        setDurationSec((d) => d + minutes * 60);
        setRemainingMs(Math.max(0, endRef.current - Date.now()));
      },
      clear,
    });
  }

  return (
    <section className={`timer${finished ? " timer--finished" : ""}`}>
      <div className="dial">
        <svg className="dial__svg" viewBox="0 0 200 200" aria-hidden="true">
          <circle className="dial__track" cx="100" cy="100" r={R} />
          <circle
            className="dial__progress"
            cx="100"
            cy="100"
            r={R}
            style={{
              strokeDasharray: CIRC,
              strokeDashoffset: dashOffset,
            }}
          />
        </svg>

        <div className="dial__center">
          {editable ? (
            <div className="dial__edit">
              <input
                className="dial__field"
                type="text"
                inputMode="numeric"
                aria-label="Minutes"
                value={String(Math.floor(durationSec / 60)).padStart(2, "0")}
                onChange={(e) => onEditField("min", e.target.value)}
                onFocus={(e) => e.target.select()}
              />
              <span className="dial__colon">:</span>
              <input
                className="dial__field"
                type="text"
                inputMode="numeric"
                aria-label="Seconds"
                value={String(durationSec % 60).padStart(2, "0")}
                onChange={(e) => onEditField("sec", e.target.value)}
                onFocus={(e) => e.target.select()}
              />
            </div>
          ) : (
            <div className="dial__readout" aria-live="polite">
              {format(displaySec)}
            </div>
          )}
          <span className="dial__status">{status}</span>
        </div>
      </div>

      {editable && (
        <div className="timer__presets">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              className={`chip${durationSec === p.sec ? " chip--active" : ""}`}
              onClick={() => setDuration(p.sec)}
            >
              {p.label}
              <span className="chip__unit">{p.unit}</span>
            </button>
          ))}
        </div>
      )}

      {finished && (
        <div className="timer__presets" role="group" aria-label="Add time">
          {ADD_MINUTES.map((m) => (
            <button key={m} className="chip" onClick={() => addTime(m * 60)}>
              +{m}
              <span className="chip__unit">min</span>
            </button>
          ))}
        </div>
      )}

      <div className="timer__controls">
        {/* When paused, Reset sits on the left and Start on the right. */}
        {!running && !finished && remainingMs !== durationMs && (
          <button className="btn btn--ghost" onClick={reset}>
            Reset
          </button>
        )}
        {!running && !finished && (
          <button className="btn btn--primary" onClick={start} disabled={remainingMs <= 0} title={startTitle}>
            {status === "paused" ? "Resume" : startLabel}
          </button>
        )}
        {running && (
          <button className="btn" onClick={pause}>
            Pause
          </button>
        )}
        {finished && (
          <button className="btn btn--primary" onClick={reset}>
            Reset
          </button>
        )}
      </div>
    </section>
  );
}
