import { useEffect, useRef, useState } from "react";
import type { TodayState } from "../hooks/useToday";
import type { RankedTask } from "../lib/todayRank";

interface Props {
  today: TodayState;
  /** The timer is running (not paused): the "then" and rest rows wait until it stops. */
  timerRunning: boolean;
  onStart: (minutes: number | null, taskId: string) => void;
  onOpenSettings: () => void;
}

const LOCKED = "Pause or finish the current task first";

// The card above the timer: Today's 3. Each morning it proposes three Todoist tasks; "Looks
// right" confirms them and the card then shows the current one with a first step, plus Start /
// Done / Not today. Start runs the timer on it. Done closes it in Todoist after a 5 s undo
// window. Not today only moves it down here and never changes Todoist. Rows swap or reorder the
// pick (local only). A failed load shows a Retry button and also retries by itself (useToday).
export default function UpNextCard({ today, timerRunning, onStart, onOpenSettings }: Props) {
  const [open, setOpen] = useState(false);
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
        <p className="upnext__why">Add your Todoist key to see what to do next.</p>
        <div className="upnext__actions">
          <button type="button" className="upnext__btn upnext__btn--primary" onClick={onOpenSettings}>
            Open Settings
          </button>
        </div>
      </section>
    );
  }

  const rest = three.rest;

  if (three.state === "finished") {
    return (
      <section className="upnext" aria-label="Up next">
        <div className="upnext__top">
          <span className="upnext__label">Today's 3 done</span>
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

  if (three.state === "proposal") {
    return (
      <section className="upnext" aria-label="Up next">
        <div className="upnext__top">
          <span className="upnext__label">Today's 3</span>
        </div>
        <ol className="upnext__three">
          {three.three.map((t, i) => (
            <li key={t.task.id} className="upnext__row">
              <div className="upnext__row-head">
                <div className="upnext__row-text">
                  <span className="upnext__rest-title">{t.title}</span>
                  <span className="upnext__rest-why">{t.reason}</span>
                </div>
                {rest.length > 0 && (
                  <button
                    type="button"
                    className="upnext__more"
                    ref={(el) => {
                      swapRefs.current[i] = el;
                    }}
                    aria-label={`Swap ${t.title}`}
                    aria-expanded={swapOpen === i}
                    aria-controls={`upnext-swap-${i}`}
                    onClick={() => setSwapOpen(swapOpen === i ? null : i)}
                  >
                    swap
                  </button>
                )}
              </div>
              {swapOpen === i && (
                <div id={`upnext-swap-${i}`} className="upnext__rest">
                  <RestList
                    rest={rest}
                    disabled={false}
                    onPick={(r) => {
                      focusSwap.current = i;
                      setSwapOpen(null);
                      today.swapRow(i, r);
                    }}
                  />
                  {hiddenHint}
                </div>
              )}
            </li>
          ))}
        </ol>
        {rest.length > 0 ? <p className="upnext__hint">{rest.length} more due today</p> : hiddenHint}
        <div className="upnext__actions">
          <button
            type="button"
            className="upnext__btn upnext__btn--primary"
            ref={looksRightRef}
            onClick={() => {
              focusTitle.current = true;
              today.confirmThree();
            }}
          >
            Looks right
          </button>
        </div>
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
    <section className={`upnext${active ? " upnext--active" : ""}`} aria-label="Up next">
      <div className="upnext__top">
        <span className="upnext__label">
          {active ? "On the timer" : "Now"} · {three.position} of {three.total}
        </span>
      </div>
      <h2 className="upnext__title" ref={titleRef} tabIndex={-1}>
        {item.title}
      </h2>
      <p className="upnext__why">{item.firstStep ? `First step: ${item.firstStep}` : item.reason}</p>
      <div className="upnext__actions">
        {!active && (
          <button
            type="button"
            className="upnext__btn upnext__btn--primary"
            onClick={() => {
              setOpen(false);
              onStart(item.task.minutes, item.task.id);
            }}
          >
            Start task
          </button>
        )}
        <button
          type="button"
          className="upnext__btn"
          onClick={() => {
            focusPickMore.current = others.length === 0;
            today.done(item);
          }}
          disabled={!!today.pendingDone}
        >
          Done
        </button>
        <button
          type="button"
          className="upnext__btn"
          onClick={() => {
            focusPickMore.current = others.length === 0;
            today.notToday(item);
          }}
        >
          Not today
        </button>
      </div>
      {note}
      {others.length > 0 && (
        <ul className="upnext__rest-list upnext__then">
          {others.map((t) => (
            <li key={t.task.id} className="upnext__rest-item">
              <button
                type="button"
                className="upnext__rest-btn"
                disabled={locked}
                title={locked ? LOCKED : undefined}
                onClick={() => pickRest(t)}
              >
                <span className="upnext__then-word">then</span> <span className="upnext__rest-title upnext__rest-title--inline">{t.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 ? (
        <button
          type="button"
          className="upnext__more upnext__more--line"
          aria-expanded={open}
          aria-controls="upnext-rest"
          onClick={() => setOpen((o) => !o)}
        >
          {restLine}
        </button>
      ) : (
        hiddenHint
      )}
      {open && rest.length > 0 && (
        <div id="upnext-rest" className="upnext__rest">
          <RestList rest={rest} disabled={locked} onPick={pickRest} />
          {hiddenHint}
        </div>
      )}
    </section>
  );
}

function RestList({
  rest,
  disabled,
  onPick,
}: {
  rest: RankedTask[];
  disabled: boolean;
  onPick: (r: RankedTask) => void;
}) {
  return (
    <ol className="upnext__rest-list">
      {rest.map((r) => (
        <li key={r.task.id} className="upnext__rest-item">
          <button
            type="button"
            className="upnext__rest-btn"
            disabled={disabled}
            title={disabled ? LOCKED : undefined}
            onClick={() => onPick(r)}
          >
            <span className="upnext__rest-title">{r.title}</span>
            <span className="upnext__rest-why">{r.reason}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
