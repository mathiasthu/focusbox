import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from "react";
import {
  bestStreak,
  dayKey,
  dayLabel,
  historyGrid,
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
  /** Habits whose delete is waiting out the undo window: hidden here and left out of the
   * counts, but still in `habits` (their tombstone is not written until the undo expires). */
  pendingIds: ReadonlySet<string>;
  /** Ask App to delete a habit (undoable); the tombstone is written later. */
  onRequestDelete: (habit: Habit) => void;
}

const MAX_NAME = 80;

/** The contents of the habits column (App.tsx supplies the <section> around it). */
export default function HabitTracker({ habits, onChange, today, pendingIds, onRequestDelete }: Props) {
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

  // Everything the user can see or count: no tombstones, no pending deletes.
  const visible = liveHabits(habits).filter((h) => !pendingIds.has(h.id));
  const { done, total } = todayProgress(visible, today);
  const rate = weekRate(visible, today);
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
            <span>
              Today{" "}
              <span className="habits__progress-count">
                {done} of {total}
              </span>
            </span>
            {rate !== null && <span>This week {Math.round(rate * 100)}%</span>}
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
            onDelete={() => onRequestDelete(habit)}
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
    </>
  );
}

interface RowProps {
  habit: Habit;
  today: string;
  week: { key: string; initial: string }[];
  onUpdate: (next: Habit) => void;
  /** Absent in the compact row: no "…" menu, no rename, no history. */
  onDelete?: () => void;
  /** The narrow-window popover's row: check, name, streak on one line. */
  compact?: boolean;
}

const HISTORY_HEADS = ["M", "T", "W", "T", "F", "S", "S"];

export function HabitRow({ habit, today, week, onUpdate, onDelete, compact = false }: RowProps) {
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // "Show history" flips this row's dots to a 5-week calendar. Per row, not persisted.
  const [historyOpen, setHistoryOpen] = useState(false);
  // What the latest plain click on this row changed. A double-click is two clicks plus a
  // dblclick: click 1 ticks (below), click 2 is ignored, and dblclick undoes click 1 and
  // renames. The undo is a NEW, later write on the current habit (not a restore of an old
  // object): click 1 may already have synced, and per-day last-write-wins would otherwise
  // let it come back on every device.
  const lastClick = useRef<{ key: string; prevDone: boolean; at: number } | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreWrapRef = useRef<HTMLDivElement>(null);
  const refocusToggle = useRef(false);

  useEffect(() => {
    if (!editing && refocusToggle.current) {
      refocusToggle.current = false;
      toggleRef.current?.focus();
    }
  }, [editing]);

  // Opening the menu moves focus to its first item.
  useEffect(() => {
    if (menuOpen) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [menuOpen]);

  // A click outside the menu closes it (focus is left where the click put it).
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: globalThis.MouseEvent) => {
      if (!moreWrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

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

  function closeMenu(refocus: boolean) {
    setMenuOpen(false);
    if (refocus) moreRef.current?.focus();
  }

  function onMenuKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
    } else if (e.key === "Tab") setMenuOpen(false);
  }

  if (editing) {
    return (
      <li className={`habit habit--editing${doneToday ? " habit--done" : ""}`}>
        <RenameInput initial={habit.name} onSave={saveName} onCancel={() => stopEditing(true)} />
      </li>
    );
  }

  const streakText = current === 0 ? "no streak" : `${current} ${current === 1 ? "day" : "days"}`;
  const streakClass = `habit__streak${current === 0 ? " habit__streak--none" : ""}`;

  const toggleProps = compact
    ? {}
    : {
        onDoubleClick: onToggleDoubleClick,
        onKeyDown: (e: ReactKeyboardEvent<HTMLButtonElement>) => {
          if (e.repeat && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            return;
          }
          // Double-click is mouse-only; F2 is the keyboard route to rename.
          if (e.key === "F2") {
            e.preventDefault();
            setEditing(true);
          }
        },
      };

  return (
    <li
      className={`habit${doneToday ? " habit--done" : ""}${compact ? " habit--compact" : ""}${
        menuOpen ? " habit--menu-open" : ""
      }`}
    >
      <button
        ref={toggleRef}
        type="button"
        className="habit__toggle"
        aria-pressed={doneToday}
        aria-label={label}
        title={doneToday ? "Done today, click to undo" : "Click to mark done today"}
        onClick={onToggleClick}
        {...toggleProps}
      >
        <span className="habit__check" aria-hidden="true">
          {doneToday ? "✓" : ""}
        </span>
        <span className="habit__name">{habit.name}</span>
        {compact ? (
          <span className={streakClass} aria-hidden="true">
            {streakText}
          </span>
        ) : historyOpen ? (
          <span className="habit__meta habit__meta--history" aria-hidden="true">
            <span className="habit__history">
              {HISTORY_HEADS.map((h, i) => (
                <span key={i} className="habit__cell-head">
                  {h}
                </span>
              ))}
              {historyGrid(today).flatMap((row) =>
                row.map((cell) => {
                  const dayDone = !cell.isFuture && isDone(habit, cell.key);
                  const cls =
                    "habit__cell" +
                    (dayDone ? " habit__cell--done" : "") +
                    (cell.isFuture ? " habit__cell--future" : "") +
                    (cell.isToday && !dayDone ? " habit__cell--today" : "");
                  return <span key={cell.key} className={cls} />;
                }),
              )}
            </span>
            <span className="habit__meta-foot">
              <BestStreak habit={habit} />
              <span className={streakClass}>{streakText}</span>
            </span>
          </span>
        ) : (
          <span className="habit__meta" aria-hidden="true">
            <span className="habit__week">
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
            <span className={streakClass}>{streakText}</span>
          </span>
        )}
      </button>
      {!compact && onDelete && (
        <div className="habit__more" ref={moreWrapRef}>
          <button
            ref={moreRef}
            type="button"
            className="habit__more-btn"
            aria-label={`More actions for ${habit.name}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((o) => !o)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && !menuOpen) {
                e.preventDefault();
                setMenuOpen(true);
              } else if (e.key === "Escape" && menuOpen) {
                e.preventDefault();
                setMenuOpen(false);
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
              <circle cx="2.5" cy="7" r="1.3" />
              <circle cx="7" cy="7" r="1.3" />
              <circle cx="11.5" cy="7" r="1.3" />
            </svg>
          </button>
          {menuOpen && (
            <div
              ref={menuRef}
              className="habit__menu"
              role="menu"
              aria-label={`Actions for ${habit.name}`}
              onKeyDown={onMenuKeyDown}
            >
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="habit__menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  setEditing(true);
                }}
              >
                Rename
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="habit__menu-item"
                onClick={() => {
                  setHistoryOpen((o) => !o);
                  closeMenu(true);
                }}
              >
                {historyOpen ? "Hide history" : "Show history"}
              </button>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="habit__menu-item habit__menu-item--danger"
                onClick={() => {
                  setMenuOpen(false);
                  onDelete();
                }}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function BestStreak({ habit }: { habit: Habit }) {
  const best = bestStreak(habit);
  return (
    <span className="habit__best">
      Best {best} {best === 1 ? "day" : "days"}
    </span>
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
