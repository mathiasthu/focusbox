import type { ReactNode } from "react";
import { isDone, liveHabits, sortHabits, type Habit } from "../../lib/habits";
import { shortTime, type Agenda } from "../../lib/dotAgenda";
import type { Did } from "../../lib/dotDay";
import { minuteWord } from "../../lib/dotDial";
import type { LeftTab } from "../../lib/todaySettings";
import { CheckIcon, PanelLeftOpenIcon, XIcon } from "../icons";

interface Props {
  agenda: Agenda | null;
  now: number;
  did: Did[];
  /** A finished task still on its way here: its place is kept, but empty. */
  hold: string | null;
  /** Shown when there is no calendar yet, or it couldn't be loaded. */
  connect: ReactNode;
  habits: Habit[] | null;
  today: string;
  onHabit: (h: Habit) => void;
  /** Opens the calendar, habits and tasks in full. */
  onFull?: (tab?: LeftTab) => void;
  /** Set while the day is a drawer over a narrow window. */
  onClose?: () => void;
}

const SHOW_DID = 5;
const SHOW_NEXT = 7;
const SHOW_HABITS = 6;
/** Time between two events is space between them, up to a point; a taller window gives more. */
const gap = (minutes: number) => `clamp(7px, ${(1 + Math.max(0, minutes) * 0.035).toFixed(2)}cqh, 64px)`;

// The day at a glance: what got done, now, and what is still coming.
export default function DayRail({ agenda, now, did, hold, connect, habits, today, onHabit, onFull, onClose }: Props) {
  const shown = did.slice(-SHOW_DID);
  const earlier = did.length - shown.length;
  const rows = agenda?.rows.slice(0, SHOW_NEXT) ?? [];
  const later = (agenda?.rows.length ?? 0) - rows.length;
  const list = habits ? sortHabits(liveHabits(habits)) : [];
  let last = now;
  return (
    <div className="dt-rail">
      <header className="dt-rail__head">
        <h2>{agenda?.head ?? "Today"}</h2>
        {onFull && (
          <button type="button" className="iconbtn dt-rail__full" aria-label="Open the full calendar" title="Open the full calendar" onClick={() => onFull("today")}>
            <PanelLeftOpenIcon size={17} />
          </button>
        )}
        {onClose && (
          <button type="button" className="iconbtn dt-rail__full" aria-label="Close your day" title="Close" onClick={onClose}>
            <XIcon size={16} />
          </button>
        )}
      </header>
      <ol className="dt-line">
        {earlier > 0 && <li className="dt-did dt-did--more">{earlier} earlier</li>}
        {shown.map((d) => (
          <li
            key={d.key}
            className={`dt-did${d.half ? " dt-did--half" : ""}${hold === d.key ? " dt-did--hold" : ""}`}
            title={d.half ? `${d.title}: ${minuteWord(d.minutes)} so far` : d.title}
          >
            <i data-did={d.key} />
            <span>{d.half ? `${d.title}, ${d.minutes} min` : d.title}</span>
          </li>
        ))}
        <li className="dt-now" aria-label={`Now, ${shortTime(now)}`}>
          <time>{shortTime(now)}</time>
          <i />
        </li>
        {rows.map((r) => {
          const space = r.now ? "7px" : gap((r.start - last) / 60_000);
          last = Math.max(last, r.end);
          return (
            <li key={r.key} className={`dt-ev${r.now ? " dt-ev--now" : ""}`} style={{ marginTop: space }}>
              <time>{r.now ? "" : shortTime(r.start)}</time>
              <div title={`${r.title}, ${shortTime(r.start)} to ${shortTime(r.end)}`}>
                <span>{r.title}</span>
                {(r.now || r.end - r.start > 60 * 60_000) && <small>until {shortTime(r.end)}</small>}
              </div>
            </li>
          );
        })}
        {later > 0 && (
          <li className="dt-ev dt-ev--more">
            {onFull ? (
              <button type="button" onClick={() => onFull("today")}>
                {later} later
              </button>
            ) : (
              <span>{later} later</span>
            )}
          </li>
        )}
      </ol>
      {connect}
      {list.length > 0 && (
        <div className="dt-habits" role="group" aria-label="Habits">
          {list.slice(0, SHOW_HABITS).map((h) => {
            const on = isDone(h, today);
            return (
              <button key={h.id} type="button" aria-pressed={on} title={h.name} onClick={() => onHabit(h)}>
                <i>
                  <CheckIcon size={18} strokeWidth={2.2} />
                </i>
                <span>{h.name}</span>
              </button>
            );
          })}
          {list.length > SHOW_HABITS && onFull && (
            <button type="button" className="dt-habits__more" onClick={() => onFull("habits")}>
              {list.length - SHOW_HABITS} more habits
            </button>
          )}
        </div>
      )}
    </div>
  );
}
