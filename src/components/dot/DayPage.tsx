import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { SINK_MS, sink } from "./motion";
import type { TodayState } from "../../hooks/useToday";
import type { RankedTask } from "../../lib/todayRank";
import { dayStartMs } from "../../lib/todayCalendar";
import { connectedSources } from "../../lib/calendarSources";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "../icons";
import PageCalendar from "./PageCalendar";
import { adjacentDay, plannerDate } from "../../lib/dayPlanner";
import "./DayPage.css";

export interface WholeDay {
  calendar: { today: TodayState; onConnect: () => void; onICloud: () => void; connectNote: string | null } | null;
  /** Stays mounted while the page is closed to manage the separate Tasks window. */
  tasks: ((shown: boolean) => ReactNode) | null;
  habits: ReactNode;
}

interface Props extends WholeDay {
  now: number;
  upNext: RankedTask | null;
  open: boolean;
  onClose: () => void;
  /** What opened it: the keyboard goes back there. */
  from: RefObject<HTMLElement | null>;
}

/** Things on the page that close themselves with Escape. */
const ACTIVE_EVENT = ".today-cal__draft, .today-cal [aria-busy=true], .today-cal__note[role=group]";
const OWN_ESCAPE = "input, textarea, select, [contenteditable='true'], .cal-card, .detail, .habit__menu, .schedule-menu, dialog, [role='menu'], [role='listbox']";

// The whole day on one page, for planning: calendar, all tasks and the habits. The start screen is
// for doing, so there is one way back.
export default function DayPage({ open, onClose, from, calendar, tasks, habits, now, upNext }: Props) {
  const page = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const today = dayStartMs(calendar?.today.now ?? now);
  const connected = connectedSources(calendar?.today.status).length > 0;
  const [date, setDate] = useState(today);
  const lastToday = useRef(today);
  const heading = new Date(date).toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short", year: "numeric",
  });
  const changeDate = (next: number) => {
    const editing = page.current?.querySelector<HTMLInputElement>(".today-cal__draft-input");
    if (editing) return editing.focus();
    if (!page.current?.querySelector(ACTIVE_EVENT)) setDate(next);
  };

  function leave(escape: boolean) {
    const root = page.current;
    const backToTasks = root?.querySelector<HTMLButtonElement>("[data-day-back]");
    if (backToTasks && (escape || root?.querySelector("[data-day-guard]"))) {
      backToTasks.click();
      return;
    }
    const draft = root?.querySelector<HTMLElement>(
      "[data-day-compose] :is(input,textarea,button):enabled, .today-cal__draft-input, .habit--editing input, .habits__add input:not(:placeholder-shown)",
    );
    if (draft) return draft.focus();
    if (root?.querySelector("[data-day-compose], .today-cal [aria-busy=true]")) return;
    onClose();
  }

  const title = calendar || tasks ? "Your whole day" : "Your habits";

  // Closed is closed at once, for the keyboard and for what lies behind. Only the picture takes a
  // moment to go; a timer ends it, because a hidden window never finishes an animation.
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  // The heading and the editable grid share one local day. A draft in progress
  // keeps its original date when the clock rolls over.
  useLayoutEffect(() => {
    const prior = lastToday.current;
    lastToday.current = today;
    // The event editor is a portal outside the page. Keep its date through midnight.
    const editing = !!page.current?.querySelector(ACTIVE_EVENT) || !!document.querySelector("dialog.event-editor[open]");
    setDate(day => !shown || (!connected && !editing) ? today : plannerDate(day, prior, today, editing));
  }, [shown, connected, today]);
  useLayoutEffect(() => {
    if (open || !shown) return;
    const run = sink(page.current);
    const end = window.setTimeout(() => setShown(false), SINK_MS);
    return () => {
      window.clearTimeout(end);
      run?.cancel();
    };
  }, [open, shown]);
  useEffect(() => {
    if (!open) return;
    back.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if ((e.target as Element | null)?.closest?.(OWN_ESCAPE) || document.querySelector(".cal-card, dialog[open], .habit__menu, .schedule-menu")) return;
      leave(true);
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      const was = from.current;
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (was?.isConnected && (!at || at === document.body || page.current?.contains(at))) was.focus({ preventScroll: true });
      });
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    // Not a dialog: what lies behind is inert already, and the Q key for a new task skips dialogs.
    <div className="dt-page" role="region" aria-label={title} hidden={!shown} inert={!open} ref={page}>
      <header>
        <h2>{title}</h2>
        <div className="dt-date" role="group" aria-label="Calendar date">
          {connected && (
            <button className="dt-date-step" aria-label="Previous calendar day" onClick={() => changeDate(adjacentDay(date, -1))}>
              <ChevronLeftIcon size={17} />
            </button>
          )}
          <span aria-live="polite">{heading}</span>
          {connected && (
            <button className="dt-date-step" aria-label="Next calendar day" onClick={() => changeDate(adjacentDay(date, 1))}>
              <ChevronRightIcon size={17} />
            </button>
          )}
          {date !== today && <button className="dt-date-today" onClick={() => changeDate(today)}>Today</button>}
        </div>
        <button type="button" className="dt-btn dt-btn--go" ref={back} onClick={() => leave(false)}>
          <ArrowLeftIcon size={16} /> Back to one thing
        </button>
      </header>
      {calendar && (
        <section className="dt-page__cal" aria-label="Calendar">
          {shown && <PageCalendar key={JSON.stringify([date, calendar.today.calendarOwner])} {...calendar} upNext={upNext} date={date} current={date === today} />}
        </section>
      )}
      {tasks && (
        <section className="dt-page__tasks" aria-label="Tasks">
          {tasks(shown)}
        </section>
      )}
      {habits && <section className="dt-page__habits habits" aria-label="Habits">{habits}</section>}
    </div>
  );
}
