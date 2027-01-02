import { useEffect, useRef, useState } from "react";
import type { TodayState } from "../hooks/useToday";
import type { RankedTask } from "../lib/todayRank";
import { uiPriority } from "../lib/todoistTasks";
import { notesModeHint, type NotesMode } from "../lib/todaySettings";
import { playLeave, TICK_HOLD_MS } from "../lib/leave";

interface Props {
  today: TodayState;
  /** The timer is running (not paused): with a task of this card on it, only that task shows. */
  timerRunning: boolean;
  /** Lines left in the user's own list in the notes: above 0 the suggestions fold into one line. */
  notesLeft: number;
  /** What "Looks right" also writes, so the card can say so. */
  notesMode: NotesMode;
  onStart: (minutes: number | null, taskId: string) => void;
  onOpenSettings: () => void;
}

/** The Tasks tab's round check, in the task's priority colour. A tick is the same as Done: the
 *  check shows for a moment, the row folds away, and Todoist hears about it once the undo time
 *  is over. */
function Tick({ task, onTick }: { task: RankedTask; onTick: (t: RankedTask) => void }) {
  const [ticked, setTicked] = useState(false);
  // Set while the row is on its way out. If the card goes first (the timer started, the view
  // closed), the tick still counts.
  const waiting = useRef<(() => void) | null>(null);
  useEffect(() => () => waiting.current?.(), []);
  const start = (row: HTMLElement | null) => {
    if (waiting.current) return;
    const finish = () => {
      if (!waiting.current) return;
      waiting.current = null;
      onTick(task);
    };
    waiting.current = finish;
    setTicked(true);
    setTimeout(() => void playLeave(waiting.current ? row : null).then(finish), TICK_HOLD_MS);
  };
  return (
    <input
      type="checkbox"
      className={`tasks-row__check tasks-row__check--p${uiPriority(task.task.priority)}`}
      checked={ticked}
      aria-label={`Complete ${task.title}, ${PRIO_WORDS[uiPriority(task.task.priority)]}`}
      title="Mark as done"
      onChange={(e) => start(e.currentTarget.closest("li"))}
    />
  );
}

const PRIO_WORDS: Record<number, string> = { 1: "priority 1", 2: "priority 2", 3: "priority 3", 4: "no priority" };

/** The line under a title: priority in words (colour alone doesn't reach everyone), then why
 *  the task is here, or its project and time when there is no reason. */
function rowLine(t: RankedTask): string {
  const p = uiPriority(t.task.priority);
  return [p < 4 ? `P${p}` : "", cleanReason(t.reason) || rowMeta(t)].filter(Boolean).join(" · ");
}

/** A ranking reason without what the row already shows: the priority (rowLine puts it first) and
 *  "Due today" (every task on this card is due today or overdue). */
export function cleanReason(reason: string): string {
  return reason
    .split(" · ")
    .filter((p) => !/^P[1-4]$/.test(p.trim()) && p.trim() !== "Due today")
    .join(" · ");
}

/** The small line under a row: project and time estimate. */
function rowMeta(t: RankedTask): string {
  return [t.task.project, t.task.minutes ? `${t.task.minutes} min` : ""].filter(Boolean).join(" · ");
}

// The card above the timer: Today's 3. Each morning it proposes three Todoist tasks; "Looks
// right" confirms them and the card then shows the current one with a first step, plus Start /
// Done / Not today. Start runs the timer on it. Done closes it in Todoist after a 5 s undo
// window. Not today only moves it down here and never changes Todoist. Rows swap or reorder the
// pick (local only). A failed load shows a Retry button and also retries by itself (useToday).
export default function UpNextCard({ today, timerRunning, notesLeft, notesMode, onStart, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
  // "Show suggestions" while the notes hold today's plan.
  const [shown, setShown] = useState(false);
  // Proposal: the row whose "swap" list is open.
  const [swapOpen, setSwapOpen] = useState<number | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const swapRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // A row picked from a list leaves it, so its button goes away: move keyboard focus to the
  // card title (active) or to the row's swap button (proposal has no title) instead of <body>.
  const focusTitle = useRef(false);
  const focusSwap = useRef<number | null>(null);
  // "Looks right", "Pick 3 more" and a Done / Not today on the last task replace the button
  // that was pressed, so keyboard focus moves on to the next state's control.
  const focusProposal = useRef(false);
  const focusPickMore = useRef(false);
  const looksRightRef = useRef<HTMLButtonElement>(null);
  const pickMoreRef = useRef<HTMLButtonElement>(null);
  const { three, current: item } = today;
  const hidden = today.hidden.length;
  const active = !!item && today.activeId === item.task.id;
  const locked = timerRunning && active;
  const itemId = item?.task.id;
  // A new proposal, pick or day starts with the lists closed: an open rest or swap list must not
  // carry over and show more than three tasks and one line.
  useEffect(() => {
    setOpen(false);
    setSwapOpen(null);
    setShown(false);
  }, [three.state, today.today]);
  // Runs after every render, but only acts on a flag set by a click or key press on the card's own
  // controls (the handler sets it, the render that follows has the new controls), so focus never
  // moves while the user types elsewhere.
  useEffect(() => {
    if (focusTitle.current) {
      focusTitle.current = false;
      titleRef.current?.focus();
    }
    if (focusSwap.current !== null) {
      swapRefs.current[focusSwap.current]?.focus();
      focusSwap.current = null;
    }
    if (focusProposal.current) {
      focusProposal.current = false;
      (swapRefs.current[0] ?? looksRightRef.current)?.focus();
    }
    if (focusPickMore.current) {
      focusPickMore.current = false;
      pickMoreRef.current?.focus();
    }
  });
  const errorLine = today.errorMessage ? (
    <p className="upnext__note upnext__note--error" role="status">
      {today.errorMessage}
      {today.retrying ? ". Trying again…" : "."}{" "}
      <button type="button" className="upnext__more" onClick={() => void today.reload()}>
        Retry
      </button>
    </p>
  ) : null;
  const note =
    errorLine ??
    (today.aiNote && (
      <p className="upnext__note" role="status">
        {today.aiNote}
      </p>
    ));
  const hiddenHint = hidden > 0 && (
    <p className="upnext__hint" title={today.hidden.map((t) => t.content).join("\n")}>
      {hidden} more due today hidden (labelled parked or claude-done, or in Ideas).
    </p>
  );

  if (!today.status && !today.ranked) {
    return <section className="upnext upnext--loading" aria-label="Up next" aria-busy="true" />;
  }

  if (today.status && !today.status.todoist) {
    return (
      <section className="upnext" aria-label="Up next">
        <span className="upnext__label">Up next</span>
        <p className="upnext__why">
          {today.status.todoistUnread
            ? "Focusbox couldn't read its saved Todoist key. It's still there. Start Focusbox again to see your tasks."
            : "Add your Todoist key to see what to do next."}
        </p>
        <div className="upnext__actions">
          <button type="button" className="upnext__btn upnext__btn--primary" onClick={onOpenSettings}>
            Open Settings
          </button>
        </div>
      </section>
    );
  }

  const rest = three.rest;
  const tick = (t: RankedTask) => {
    if (three.state === "active" && three.three.length === 1 && three.three[0].task.id === t.task.id) focusPickMore.current = true;
    setSwapOpen(null); // the rows move up, so an open swap list would sit under another task
    today.done(t);
  };

  if (three.state === "finished") {
    return (
      <section className="upnext" aria-label="Up next">
        <div className="upnext__top">
          <span className="upnext__label upnext__all-done">
            <span className="upnext__all-done-mark" aria-hidden="true" />
            Today's 3 done
          </span>
        </div>
        {rest.length > 0 ? (
          <>
            <p className="upnext__hint">{rest.length} more due today</p>
            <div className="upnext__actions">
              <button
                type="button"
                className="upnext__btn upnext__btn--primary"
                ref={pickMoreRef}
                onClick={() => {
                  focusProposal.current = true;
                  today.pickMore();
                }}
              >
                Pick 3 more
              </button>
            </div>
          </>
        ) : (
          <p className="upnext__why">Nothing else due today. Nice work.</p>
        )}
        {hiddenHint}
        {note}
      </section>
    );
  }

  if (three.state === "empty" || !item) {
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

  if (three.state === "proposal" && notesLeft > 0 && !shown) {
    return (
      <section key="folded" className="upnext upnext--folded" aria-label="Up next">
        <span className="upnext__hint">Today's plan is in your notes · {notesLeft} left</span>
        <button type="button" className="upnext__quiet" onClick={() => setShown(true)}>
          Show suggestions
        </button>
      </section>
    );
  }

  if (three.state === "proposal") {
    return (
      <section className="upnext upnext--list" aria-label="Up next">
        <div className="upnext__head">
          <h3 className="upnext__heading">Today's 3</h3>
          {notesLeft > 0 ? (
            <button type="button" className="upnext__quiet upnext__swap-btn" onClick={() => setShown(false)}>
              Hide
            </button>
          ) : (
            <span className="upnext__count">Suggested from Todoist</span>
          )}
        </div>
        <ol className="upnext__items">
          {three.three.map((t, i) => (
            <li key={t.task.id} className="upnext__item">
              <Tick task={t} onTick={tick} />
              <div className="upnext__item-main">
                <span className="upnext__item-title">{t.title}</span>
                {rowLine(t) && <span className="upnext__item-meta">{rowLine(t)}</span>}
                {swapOpen === i && (
                  <div id={`upnext-swap-${i}`} className="upnext__swap">
                    <RestList
                      rest={rest}
                      onTick={tick}
                      onPick={(r) => {
                        focusSwap.current = i;
                        setSwapOpen(null);
                        today.swapRow(i, r);
                      }}
                    />
                    {hiddenHint}
                  </div>
                )}
              </div>
              {rest.length > 0 && (
                <button
                  type="button"
                  className="upnext__btn upnext__btn--small upnext__swap-btn"
                  title="Pick another task for this spot"
                  ref={(el) => {
                    swapRefs.current[i] = el;
                  }}
                  aria-label={`Swap ${t.title}`}
                  aria-expanded={swapOpen === i}
                  aria-controls={`upnext-swap-${i}`}
                  onClick={() => setSwapOpen(swapOpen === i ? null : i)}
                >
                  Swap
                </button>
              )}
            </li>
          ))}
        </ol>
        <div className="upnext__foot">
          {rest.length > 0 ? <span className="upnext__foot-text">{rest.length} more due today</span> : hiddenHint}
          <button
            type="button"
            className="upnext__btn upnext__btn--primary upnext__btn--small"
            ref={looksRightRef}
            onClick={() => {
              focusTitle.current = true;
              today.confirmThree();
            }}
          >
            Looks right
          </button>
        </div>
        {notesModeHint(notesMode, today.status?.claude === true) && (
          <p className="upnext__hint upnext__writes">{notesModeHint(notesMode, today.status?.claude === true)}</p>
        )}
        {note}
      </section>
    );
  }

  const others = three.three.filter((t) => t.task.id !== itemId);
  const pickRest = (r: RankedTask) => {
    focusTitle.current = true;
    setOpen(false);
    today.makeCurrent(r);
  };
  const restLine = three.urgent > 0 ? `${three.urgent} urgent · ${rest.length} more due today` : `${rest.length} more due today`;

  return (
    <section className={`upnext upnext--list${active ? " upnext--active" : ""}`} aria-label="Up next">
      <div className="upnext__head">
        <h3 className="upnext__heading">{locked ? "Working on" : "Today's 3"}</h3>
        <span className="upnext__count">{active ? "On the timer" : `${three.total} left`}</span>
      </div>
      <ol className="upnext__items">
        <li key={item.task.id} className="upnext__item upnext__item--current">
          <Tick task={item} onTick={tick} />
          <div className="upnext__item-main">
            <h2 className="upnext__item-title upnext__item-title--current" ref={titleRef} tabIndex={-1}>
              {item.title}
            </h2>
            <span className="upnext__item-meta">{rowLine(item)}</span>
            {item.firstStep && <span className="upnext__item-meta">First step: {item.firstStep}</span>}
            <div className="upnext__item-actions">
              {!active && (
                <button
                  type="button"
                  className="upnext__btn upnext__btn--primary upnext__btn--small"
                  onClick={() => {
                    setOpen(false);
                    onStart(item.task.minutes, item.task.id);
                  }}
                >
                  Start this task
                </button>
              )}
              <button
                type="button"
                className="upnext__btn upnext__btn--small"
                title="Marks it done in Todoist"
                // The same as ticking its circle, so it gets the same check and fold.
                onClick={(e) => e.currentTarget.closest("li")?.querySelector<HTMLInputElement>("input")?.click()}
                disabled={!!today.pendingDone}
              >
                Done
              </button>
              <button
                type="button"
                className="upnext__btn upnext__btn--small"
                title="Leaves it out of today's suggestions. Nothing changes in Todoist."
                onClick={() => {
                  focusPickMore.current = others.length === 0;
                  today.notToday(item);
                }}
              >
                Not today
              </button>
            </div>
          </div>
        </li>
        {(locked ? [] : others).map((t) => (
          <li key={t.task.id} className="upnext__item-wrap">
            <Tick task={t} onTick={tick} />
            <button
              type="button"
              className="upnext__item upnext__item--btn"
              title={`Work on ${t.title} now`}
              onClick={() => pickRest(t)}
            >
              <span className="upnext__item-main">
                <span className="upnext__item-title">{t.title}</span>
                {rowLine(t) && <span className="upnext__item-meta">{rowLine(t)}</span>}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {note}
      {locked ? null : rest.length > 0 ? (
        <button
          type="button"
          className="upnext__quiet upnext__foot-toggle"
          aria-expanded={open}
          aria-controls="upnext-rest"
          onClick={() => setOpen((o) => !o)}
        >
          {restLine}
        </button>
      ) : (
        hiddenHint
      )}
      {open && !locked && rest.length > 0 && (
        <div id="upnext-rest" className="upnext__more-list">
          <RestList rest={rest} onTick={tick} onPick={pickRest} />
          {hiddenHint}
        </div>
      )}
    </section>
  );
}

function RestList({
  rest,
  onTick,
  onPick,
}: {
  rest: RankedTask[];
  onTick: (t: RankedTask) => void;
  onPick: (r: RankedTask) => void;
}) {
  return (
    <ul className="upnext__items upnext__items--rest">
      {rest.map((r) => (
        <li key={r.task.id} className="upnext__item-wrap">
          <Tick task={r} onTick={onTick} />
          <button
            type="button"
            className="upnext__item upnext__item--btn"
            onClick={() => onPick(r)}
          >
            <span className="upnext__item-main">
              <span className="upnext__item-title">{r.title}</span>
              {rowLine(r) && <span className="upnext__item-meta">{rowLine(r)}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
