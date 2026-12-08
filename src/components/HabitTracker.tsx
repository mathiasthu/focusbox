import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  dayKey,
  dayLabel,
  deleteHabit,
  isDone,
  lastSevenDays,
  liveHabits,
  newHabit,
  renameHabit,
  streak,
  todayProgress,
  toggleDay,
  weekRate,
  type Habit,
} from "../lib/habits";

interface Props {
  /** The full list, tombstones included; only live habits are shown. onChange gets the
   * full list back, so a delete stays as a tombstone and syncs to the other devices. */
  habits: Habit[];
  onChange: (habits: Habit[]) => void;
  /** Today's day key ("YYYY-MM-DD"); App keeps it current across midnight. */
  today: string;
}

const MAX_NAME = 80;

/** The contents of the habits column (App.tsx supplies the <section> around it). */
export default function HabitTracker({ habits, onChange, today }: Props) {
  const [draft, setDraft] = useState("");

  function addHabit() {
    const name = draft.trim();
    if (!name) return;
    // max + 1 rather than length, so a habit added after a delete still goes last.
    const order = habits.reduce((m, h) => Math.max(m, h.order), -1) + 1;
    onChange([...habits, newHabit(name, order, Date.now())]);
    setDraft("");
  }

  function update(next: Habit) {
    onChange(habits.map((h) => (h.id === next.id ? next : h)));
  }

  function remove(id: string) {
    const now = Date.now();
    onChange(habits.map((h) => (h.id === id ? deleteHabit(h, now) : h)));
  }

  const visible = liveHabits(habits);
  const { done, total } = todayProgress(habits, today);
  const rate = weekRate(habits, today);
  const week = lastSevenDays(today);

  return (
    <>
      <header className="habits__head">
        <h2 className="habits__title">Habits</h2>
        <span className="habits__date">{dayLabel(today)}</span>
      </header>

      {total > 0 && (
        <div className="habits__progress">
          <div className="habits__progress-label">
            <span>Today</span>
            <span>
              {done} of {total}
            </span>
          </div>
          <div
            className="habits__bar"
            role="progressbar"
            aria-label="Habits done today"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
          >
            <div className="habits__bar-fill" style={{ width: `${(done / total) * 100}%` }} />
          </div>
        </div>
      )}

      <ul className="habits__list">
        {visible.map((habit) => (
          <HabitRow
            key={habit.id}
            habit={habit}
            today={today}
            week={week}
            onUpdate={update}
            onDelete={() => remove(habit.id)}
          />
        ))}
        {visible.length === 0 && (
          <li className="habits__empty">
            No habits yet. Add one and tick it off each day to build a streak.
          </li>
        )}
      </ul>

      <div className="habits__add">
        <input
          className="habits__input"
          type="text"
          placeholder="Add a habit…"
          aria-label="Add a habit"
          maxLength={MAX_NAME}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // isComposing: Enter that confirms an IME candidate (Burmese, Japanese…) is not "add".
            if (e.key === "Enter" && !e.nativeEvent.isComposing) addHabit();
          }}
        />
      </div>

      {rate !== null && (
        <footer className="habits__foot">
          <span>This week</span>
          <span>{Math.round(rate * 100)}% done</span>
        </footer>
      )}
    </>
  );
}

interface RowProps {
  habit: Habit;
  today: string;
  week: { key: string; initial: string }[];
  onUpdate: (next: Habit) => void;
  onDelete: () => void;
}

function HabitRow({ habit, today, week, onUpdate, onDelete }: RowProps) {
  const [editing, setEditing] = useState(false);
  // What the latest plain click on this row changed. A double-click is two clicks plus a
  // dblclick: click 1 ticks (below), click 2 is ignored, and dblclick undoes click 1 and
  // renames. The undo is a NEW, later write on the current habit (not a restore of an old
  // object): click 1 may already have synced, and per-day last-write-wins would otherwise
  // let it come back on every device.
  const lastClick = useRef<{ key: string; prevDone: boolean; at: number } | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const refocusToggle = useRef(false);

  useEffect(() => {
    if (!editing && refocusToggle.current) {
      refocusToggle.current = false;
      toggleRef.current?.focus();
    }
  }, [editing]);

  const doneToday = isDone(habit, today);
  const current = streak(habit, today);
  const doneInWeek = week.filter((d) => isDone(habit, d.key)).length;
  const label = `${habit.name}, done ${doneInWeek} of last 7 days, ${
    current > 0 ? `streak ${current} ${current === 1 ? "day" : "days"}` : "no streak"
  }`;

  function onToggleClick(e: MouseEvent) {
    // e.detail is the click count: 1 for a normal click, 2+ for the follow-up clicks of
    // a double-click, 0 for keyboard activation (which must still tick).
    if (e.detail > 1) return;
    const key = dayKey(new Date());
    const at = Date.now();
    lastClick.current = { key, prevDone: isDone(habit, key), at };
    onUpdate(toggleDay(habit, key, at));
  }

  function onToggleDoubleClick() {
    const c = lastClick.current;
    lastClick.current = null;
    if (c && isDone(habit, c.key) !== c.prevDone) {
      onUpdate(toggleDay(habit, c.key, Math.max(Date.now(), c.at + 1)));
    }
    setEditing(true);
  }

  function stopEditing(refocus: boolean) {
    refocusToggle.current = refocus;
    setEditing(false);
  }

  function saveName(name: string, refocus: boolean) {
    const next = renameHabit(habit, name, Date.now()); // same object when empty/unchanged
    if (next !== habit) onUpdate(next);
    stopEditing(refocus);
  }

  if (editing) {
    return (
      <li className={`habit habit--editing${doneToday ? " habit--done" : ""}`}>
        <RenameInput initial={habit.name} onSave={saveName} onCancel={() => stopEditing(true)} />
      </li>
    );
  }

  return (
    <li className={`habit${doneToday ? " habit--done" : ""}`}>
      <button
        ref={toggleRef}
        type="button"
        className="habit__toggle"
        aria-pressed={doneToday}
        aria-label={label}
        title={doneToday ? "Done today, click to undo" : "Click to mark done today"}
        onClick={onToggleClick}
        onDoubleClick={onToggleDoubleClick}
        onKeyDown={(e) => {
          if (e.repeat && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            return;
          }
          // Double-click is mouse-only; F2 is the keyboard route to rename.
          if (e.key === "F2") {
            e.preventDefault();
            setEditing(true);
          }
        }}
      >
        <span className="habit__check" aria-hidden="true">
          {doneToday ? "✓" : ""}
        </span>
        <span className="habit__name">{habit.name}</span>
        <span
          className={`habit__streak${current === 0 ? " habit__streak--none" : ""}`}
          aria-hidden="true"
        >
          {current === 0 ? "—" : `${current} ${current === 1 ? "day" : "days"}`}
        </span>
        <span className="habit__week" aria-hidden="true">
          {week.map((d) => {
            const dayDone = isDone(habit, d.key);
            const cls =
              "habit__day" +
              (dayDone ? " habit__day--done" : "") +
              (d.key === today && !dayDone ? " habit__day--today" : "");
            return (
              <span key={d.key} className={cls}>
                <span className="habit__dot" />
                {d.initial}
              </span>
            );
          })}
        </span>
      </button>
      <button
        className="habit__delete"
        aria-label={`Delete ${habit.name}`}
        title="Delete habit"
        onClick={onDelete}
      >
        ×
      </button>
    </li>
  );
}

function RenameInput({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (name: string, refocus: boolean) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  // Enter and Escape unmount the input, which can also fire blur; only the first
  // outcome counts, so Escape never saves and Enter never saves twice.
  const finished = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  function finish(save: boolean, refocus = true) {
    if (finished.current) return;
    finished.current = true;
    if (save) onSave(ref.current?.value ?? initial, refocus);
    else onCancel();
  }

  return (
    <input
      ref={ref}
      className="habits__input"
      type="text"
      aria-label="Rename habit"
      maxLength={MAX_NAME}
      defaultValue={initial}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
      onBlur={(e) => finish(true, e.relatedTarget === null)}
    />
  );
}
