import { useEffect, useRef, useState } from "react";
import type { TodayState } from "../hooks/useToday";

interface Props {
  today: TodayState;
  onStart: (minutes: number | null, taskId: string) => void;
  onOpenSettings: () => void;
}

// "Up next" above the timer: the top-ranked Todoist task, one line on why, and
// Start / Done / Skip. Start runs the timer on it. Done closes it in Todoist after a 5 s
// undo window. Skip only moves it down here and never changes Todoist.
// "See all" lists every task due today or overdue; clicking one makes it Up next (local
// only). A failed load shows a Retry button and also retries by itself (useToday).
export default function UpNextCard({ today, onStart, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  // A row picked from the list leaves the list (it becomes Up next), so its button goes
  // away: move keyboard focus to the new Up next title instead of dropping it on <body>.
  const focusTitle = useRef(false);
  const list = today.ranked ?? [];
  const item = list[0] ?? null;
  const rest = list.slice(1);
  const count = list.length;
  const hidden = today.hidden.length;
  const active = item && today.activeId === item.task.id;
  const itemId = item?.task.id;
  useEffect(() => {
    if (!focusTitle.current) return;
    focusTitle.current = false;
    titleRef.current?.focus();
  }, [itemId]);
  const errorLine = today.errorMessage ? (
    <p className="upnext__note upnext__note--error" role="status">
      {today.errorMessage}
      {today.retrying ? ". Trying again…" : "."}{" "}
      <button type="button" className="upnext__more" onClick={() => void today.reload()}>
        Retry
      </button>
    </p>
  ) : null;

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
        {errorLine ?? (
          <p className="upnext__why">
            {today.ranked ? "Nothing due today in Todoist. Nice work." : "Loading your tasks…"}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className={`upnext${active ? " upnext--active" : ""}`} aria-label="Up next">
      <div className="upnext__top">
        <span className="upnext__label">{active ? "On the timer" : "Up next"}</span>
        {(count > 1 || hidden > 0) && (
          <button
            type="button"
            className="upnext__more"
            aria-expanded={open}
            aria-controls="upnext-rest"
            onClick={() => setOpen((o) => !o)}
          >
            1 of {count} · {open ? "hide" : `see all ${count}`}
          </button>
        )}
      </div>
      <h2 className="upnext__title" ref={titleRef} tabIndex={-1}>
        {item.title}
      </h2>
      <p className="upnext__why">{item.reason}</p>
      <div className="upnext__actions">
        {!active && (
          <button
            type="button"
            className="upnext__btn upnext__btn--primary"
            onClick={() => onStart(item.task.minutes, item.task.id)}
          >
            Start task
          </button>
        )}
        <button type="button" className="upnext__btn" onClick={() => today.done(item)} disabled={!!today.pendingDone}>
          Done
        </button>
        <button type="button" className="upnext__btn" onClick={() => today.skip(item)}>
          Skip
        </button>
      </div>
      {errorLine ??
        (today.aiNote && (
          <p className="upnext__note" role="status">
            {today.aiNote}
          </p>
        ))}
      {open && (rest.length > 0 || hidden > 0) && (
        <div id="upnext-rest" className="upnext__rest">
          {rest.length > 0 && (
            <ol className="upnext__rest-list" start={2}>
              {rest.map((r) => (
                <li key={r.task.id} className="upnext__rest-item">
                  <button
                    type="button"
                    className="upnext__rest-btn"
                    title="Make this Up next"
                    onClick={() => {
                      focusTitle.current = true;
                      today.promote(r);
                    }}
                  >
                    <span className="upnext__rest-title">{r.title}</span>
                    <span className="upnext__rest-why">{r.reason}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
          {rest.length > 0 && <p className="upnext__hint">Click a task to make it Up next.</p>}
          {hidden > 0 && (
            <p className="upnext__hint" title={today.hidden.map((t) => t.content).join("\n")}>
              {hidden} more due today hidden (labelled parked or claude-done, or in Ideas).
            </p>
          )}
        </div>
      )}
    </section>
  );
}
