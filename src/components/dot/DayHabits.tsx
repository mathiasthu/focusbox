import { useEffect, useRef, useState } from "react";
import { isDone, liveHabits, newHabit, sortHabits, streak, toggleDay, type Habit } from "../../lib/habits";
import { CheckIcon, PlusIcon } from "../icons";

interface Props {
  /** The full list, deleted ones included: that is what goes back. */
  habits: Habit[];
  onChange: (next: Habit[]) => void;
  /** Local day key. */
  today: string;
  /** Deleted a moment ago, Undo is still on screen. */
  pendingIds: ReadonlySet<string>;
  /** Opens the weeks before, when there is no calendar whose button leads there too. */
  onWeeks?: () => void;
}

const MAX_NAME = 80;

// Today's habits under the day: the whole name, an empty ring until it is done, and a place to add
// one. Renaming, deleting and the weeks before are on the page with the whole day.
export default function DayHabits({ habits, onChange, today, pendingIds, onWeeks }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = sortHabits(liveHabits(habits)).filter((h) => !pendingIds.has(h.id));
  const done = shown.filter((h) => isDone(h, today)).length;

  // A new one goes last: bring it into view.
  const was = useRef(shown.length);
  useEffect(() => {
    if (shown.length > was.current) list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
    was.current = shown.length;
  }, [shown.length]);

  const now = useRef({ habits, onChange });
  now.current = { habits, onChange };
  /** False = there was nothing to add. */
  const add = (words = draft) => {
    const name = words?.replace(/\s+/g, " ").trim();
    if (!name) return false;
    const { habits: all, onChange: put } = now.current;
    put([...all, newHabit(name, all.reduce((m, h) => Math.max(m, h.order), -1) + 1, Date.now())]);
    return true;
  };

  return (
    <section className="dt-habits" aria-label="Habits">
      <h3>
        Habits {shown.length > 0 && <small>{done} of {shown.length} today</small>}
        {onWeeks && shown.length > 0 && (
          <button type="button" className="dt-habits__weeks" title="Your habits by week, and where to rename or delete one" onClick={onWeeks}>
            Weeks
          </button>
        )}
      </h3>
      {shown.length > 0 && (
        <ul ref={list}>
          {shown.map((h) => {
            const on = isDone(h, today);
            const days = streak(h, today);
            return (
              <li key={h.id}>
                <button type="button" aria-pressed={on} onClick={() => onChange(habits.map((x) => (x.id === h.id ? toggleDay(x, today, Date.now()) : x)))}>
                  <i>{on && <CheckIcon size={13} strokeWidth={2.8} />}</i>
                  <span>{h.name}</span>
                  {days > 1 && <small>{days} days</small>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {draft === null ? (
        <button type="button" className="dt-habits__add" onClick={() => setDraft("")}>
          <PlusIcon size={15} /> Add a habit
        </button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setDraft(add() ? "" : null);
          }}
        >
          <input
            autoFocus
            value={draft}
            maxLength={MAX_NAME}
            autoComplete="off"
            aria-label="New habit"
            placeholder="New habit, then Enter"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              setDraft(null);
            }}
            onBlur={() => {
              // Another app came forward: half a name is not a habit, it waits here.
              if (!document.hasFocus()) return;
              const words = draft;
              setDraft(null);
              // After the click that took the keyboard away: a new row now would slide the list
              // from under the pointer.
              window.setTimeout(() => add(words), 180);
            }}
          />
        </form>
      )}
    </section>
  );
}
