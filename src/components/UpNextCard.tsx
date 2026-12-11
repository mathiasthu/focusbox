import { useState } from "react";
import type { TodayState } from "../hooks/useToday";
import { TOP_N } from "../lib/todayRank";

interface Props {
  today: TodayState;
  onStart: (minutes: number | null, taskId: string) => void;
  onOpenSettings: () => void;
}

// "Up next" above the timer: the top-ranked Todoist task, one line on why, and
// Start / Done / Skip. Start runs the timer on it. Done closes it in Todoist after a 5 s
// undo window. Skip only moves it down here and never changes Todoist.
export default function UpNextCard({ today, onStart, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const list = today.ranked ?? [];
  const item = list[0] ?? null;
  const rest = list.slice(1, TOP_N);
  const count = Math.min(TOP_N, list.length);
  const active = item && today.activeId === item.task.id;

  if (!today.status && !today.ranked) {
    return <section className="upnext upnext--loading" aria-label="Up next" aria-busy="true" />;
  }

  if (today.status && !today.status.todoist) {
    return (
      <section className="upnext" aria-label="Up next">
        <span className="upnext__label">Up next</span>
        <p className="upnext__why">Add your Todoist key to see what to do next.</p>
        <div className="upnext__actions">
          <button type="button" className="upnext__btn upnext__btn--primary" onClick={onOpenSettings}>
            Open Settings
          </button>
        </div>
      </section>
    );
  }

  if (!item) {
    return (
      <section className="upnext" aria-label="Up next">
        <span className="upnext__label">Up next</span>
        <p className="upnext__why">
          {today.errorMessage ?? (today.ranked ? "Nothing left in Todoist. Nice work." : "Loading your tasks…")}
        </p>
      </section>
    );
  }

  return (
    <section className={`upnext${active ? " upnext--active" : ""}`} aria-label="Up next">
      <div className="upnext__top">
        <span className="upnext__label">{active ? "On the timer" : "Up next"}</span>
        {count > 1 && (
          <button
            type="button"
            className="upnext__more"
            aria-expanded={open}
            aria-controls="upnext-rest"
            onClick={() => setOpen((o) => !o)}
          >
            1 of {count} · {open ? "hide" : "see all"}
          </button>
        )}
      </div>
      <h2 className="upnext__title">{item.title}</h2>
      <p className="upnext__why">{item.reason}</p>
      <div className="upnext__actions">
        {!active && (
          <button
            type="button"
            className="upnext__btn upnext__btn--primary"
            onClick={() => onStart(item.task.minutes, item.task.id)}
          >
            Start
          </button>
        )}
        <button type="button" className="upnext__btn" onClick={() => today.done(item)} disabled={!!today.pendingDone}>
          Done
        </button>
        <button type="button" className="upnext__btn" onClick={() => today.skip(item)}>
          Skip
        </button>
      </div>
      {(today.errorMessage || today.aiNote) && (
        <p className={`upnext__note${today.errorMessage ? " upnext__note--error" : ""}`} role="status">
          {today.errorMessage ?? today.aiNote}
        </p>
      )}
      {open && rest.length > 0 && (
        <ol id="upnext-rest" className="upnext__rest" start={2}>
          {rest.map((r) => (
            <li key={r.task.id} className="upnext__rest-item">
              <span className="upnext__rest-title">{r.title}</span>
              <span className="upnext__rest-why">{r.reason}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
