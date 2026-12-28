import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSlidingMarker } from "../lib/slidingMarker";
import type { TodayState } from "../hooks/useToday";
import {
  DAY_PX,
  allDayEvents,
  clearSpot,
  dayHeading,
  hourLabels,
  isWorkBlock,
  layoutEvents,
  nowLine,
  upNextBlock,
  labelSlotMinutes,
  timeLabel,
} from "../lib/todayCalendar";
import { effectiveLeftTab, leftTabs, type LeftTab } from "../lib/todaySettings";
import { GOOGLE_UNAVAILABLE, unreadText } from "../lib/todayBridge";
import type { RankedTask } from "../lib/todayRank";
import { alreadyPlanned } from "../lib/calendarEdit";
import CalendarEditLayer from "./CalendarEditLayer";
import { XIcon } from "./icons";

interface Props {
  today: TodayState;
  /** The habit tracker is on too: it gets a tab. */
  habitsOn: boolean;
  /** Todoist is connected: the Tasks tab. */
  tasksOn: boolean;
  tab: LeftTab;
  onTab: (t: LeftTab) => void;
  /** The current habits column, unchanged. */
  habits: ReactNode;
  /** The Tasks tab's content. */
  tasks: ReactNode;
  upNext: RankedTask | null;
  /** Epoch ms the running timer ends, when it runs on the current task. */
  nowUntil: number | null;
  onConnectCalendar: () => void;
  connectNote: string | null;
  /** Set while the column is slid in over a narrow window: shows a close button. */
  onClose?: () => void;
}

// Left column of the Today view (wide windows only, like the habits column it shares a
// slot with): a day calendar from 8 AM to 10 PM with today's Google Calendar events, the
// "now" line and the Up next task as a clay block. Events open a card (details, delete),
// blocks drag to other times and dragging on empty time draws a new event: that lives in
// CalendarEditLayer.tsx.
export default function TodayColumn({ today, habitsOn, tasksOn, tab: storedTab, onTab, habits, tasks, upNext, nowUntil, onConnectCalendar, connectNote, onClose }: Props) {
  const tabs = leftTabs(tasksOn, habitsOn);
  const tab = effectiveLeftTab(storedTab, tabs);
  const multi = tabs.length > 1;
  const labels: Record<LeftTab, string> = { today: "Today", tasks: "Tasks", habits: "Habits" };
  const tabRow = useRef<HTMLDivElement>(null);
  useSlidingMarker(tabRow, ".today-tabs__opt--active", [tab, tabs.length]);
  return (
    <div className="today-col">
      <div className="today-col__head">
        {multi ? (
          <div className="today-tabs" role="tablist" aria-label="Left column" ref={tabRow}>
            {tabs.map((t, i) => (
              <button
                key={t}
                type="button"
                role="tab"
                id={`today-tab-${t}`}
                aria-selected={tab === t}
                aria-controls="today-col-panel"
                className={`today-tabs__opt${tab === t ? " today-tabs__opt--active" : ""}`}
                onClick={() => onTab(t)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    const step = e.key === "ArrowRight" ? 1 : -1;
                    const next = tabs[(i + step + tabs.length) % tabs.length];
                    onTab(next);
                    document.getElementById(`today-tab-${next}`)?.focus();
                  }
                }}
                tabIndex={tab === t ? 0 : -1}
              >
                {labels[t]}
              </button>
            ))}
          </div>
        ) : (
          <h2 className="today-col__title">Today</h2>
        )}
        <span className="today-col__date">{dayHeading(today.now)}</span>
        {onClose && (
          <button type="button" className="iconbtn today-col__close" aria-label="Close" title="Close" onClick={onClose}>
            <XIcon size={14} />
          </button>
        )}
      </div>
      <div
        id="today-col-panel"
        className="today-col__body"
        role={multi ? "tabpanel" : undefined}
        aria-labelledby={multi ? `today-tab-${tab}` : undefined}
      >
        {tasksOn && tasks}
        {tab === "today" ? (
          <DayCalendar today={today} upNext={upNext} nowUntil={nowUntil} onConnect={onConnectCalendar} connectNote={connectNote} />
        ) : tab === "tasks" ? (
          null
        ) : (
          habits
        )}
      </div>
    </div>
  );
}

// Shortest "Now" block in pixels, so its label keeps a line of room.
const NOW_BLOCK_MIN_PX = 24;
// Room a short appointment keeps on the page with the whole day, in minutes.
const SHORT_EVENT_MIN = 24;
// The name and time of a work block behind them need this much height.
const WORK_LABEL_PX = 32;
// Space kept under the grid (the calendar's bottom padding).
const GRID_BOTTOM_PX = 28;

/**
 * How much to stretch the 8 AM to 10 PM grid so it fills the column: the visible height of
 * the column (not the content, which the grid itself makes taller) below the grid's top,
 * over the grid's natural height. Never below 1, so a short window scrolls as before.
 */
function useFillScale(gridRef: React.RefObject<HTMLDivElement | null>, active: boolean): number {
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const col = grid?.closest(".today-col");
    const viewport = col?.parentElement;
    if (!active || !grid || !col || !viewport) return;
    const measure = () => {
      const top = grid.getBoundingClientRect().top - col.getBoundingClientRect().top;
      const room = viewport.clientHeight - top - GRID_BOTTOM_PX;
      const next = Math.max(1, room / DAY_PX);
      setScale((prev) => (Math.abs(prev - next) < 0.005 ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(viewport);
    ro.observe(col);
    return () => ro.disconnect();
  }, [gridRef, active]);
  return scale;
}

export function DayCalendar({
  today,
  upNext,
  nowUntil,
  onConnect,
  connectNote,
  workBehind = false,
  current = true,
  addRef,
}: {
  today: TodayState;
  upNext: RankedTask | null;
  nowUntil: number | null;
  onConnect: () => void;
  connectNote: string | null;
  /** The page with the whole day: work blocks lie behind, so appointments get the width. */
  workBehind?: boolean;
  current?: boolean;
  addRef?: React.Ref<() => void>;
}) {
  const nowRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const scrolled = useRef(false);
  const connected = today.status?.google === "connected";
  // Every pixel value below is drawn times k (the layout functions work in the 44 px hour).
  const fill = useFillScale(gridRef, connected);
  const k = workBehind ? Math.max(fill, 1.4) : fill;

  // Bring the now line into view once, when the calendar first shows.
  useEffect(() => {
    if (!connected || scrolled.current || !nowRef.current) return;
    scrolled.current = true;
    nowRef.current.scrollIntoView({ block: "center" });
  }, [connected, today.events]);

  if (!today.status) return null;

  if (!connected) {
    const state = today.status.google;
    const reconnect = state === "reconnect";
    if (state === "unavailable") {
      return (
        <div className="today-cal__empty">
          <p className="today-cal__empty-text">See today's events here, next to what's up next.</p>
          <button type="button" className="btn today-cal__connect today-cal__connect--off" disabled>
            {GOOGLE_UNAVAILABLE}
          </button>
        </div>
      );
    }
    return (
      <div className="today-cal__empty">
        <p className="today-cal__empty-text">
          {reconnect
            ? "Google signed Focusbox out. Sign in again to see today's events."
            : "See today's events here, next to what's up next."}
        </p>
        <button type="button" className="btn btn--primary today-cal__connect" onClick={onConnect}>
          {reconnect ? "Reconnect Google Calendar" : "Connect Google Calendar"}
        </button>
        {connectNote && (
          <span className="setting__hint" role="status">
            {connectNote}
          </span>
        )}
        <span className="setting__hint">Focusbox only changes your calendar when you add, move or delete an event here.</span>
      </div>
    );
  }

  const events = today.events ?? [];
  const allDay = allDayEvents(events);
  const now = current ? nowLine(today.now) : null;
  // While the timer runs on the current task the block is where the work really is: from the
  // now line to the end of the timer (never shorter than the suggested block's minimum).
  const running = upNext && nowUntil !== null && now !== null ? nowUntil : null;
  // Timer running before the grid starts (before 8 AM): no block at all, rather than a dashed
  // suggestion that isn't where the work is.
  const nowHeight =
    running !== null && now !== null ? Math.min(DAY_PX - now, Math.max(NOW_BLOCK_MIN_PX, (nowLine(running) ?? DAY_PX) - now)) : 0;
  // A task that already has a time in today's calendar isn't suggested a second one.
  const slot =
    nowUntil === null && upNext && !alreadyPlanned(upNext.title, events, today.now)
      ? upNextBlock(today.now, upNext.task.minutes, events, labelSlotMinutes(upNext.title))
      : null;
  const front = workBehind ? layoutEvents(events.filter((e) => !isWorkBlock(e)), today.now, SHORT_EVENT_MIN) : layoutEvents(events, today.now);
  const placed = workBehind
    ? [
        ...layoutEvents(events.filter(isWorkBlock), today.now).map((p) => ({ ...p, behind: { label: clearSpot(p, slot ? [...front, slot] : front, WORK_LABEL_PX) } })),
        ...front,
      ]
    : front;

  return (
    <div className="today-cal">
      {allDay.length > 0 && (
        <ul className="today-cal__allday" aria-label="All day">
          {allDay.map((e) => (
            <li key={e.id} className={`today-cal__chip today-tint-${e.calendar % 4}`}>
              {e.title}
            </li>
          ))}
        </ul>
      )}
      {today.eventsError && (
        <p className="today-cal__error" role="status">
          Couldn't load Google Calendar
          {events.length ? ". Showing the last ones" : ""}
          {today.retrying ? ". Trying again…" : "."}{" "}
          <button type="button" className="today-cal__retry" onClick={() => void today.reload()}>
            Retry
          </button>
        </p>
      )}
      {!today.eventsError && today.unreadCalendars.length > 0 && (
        <p className="today-cal__error" role="status">
          {unreadText(today.unreadCalendars)}.{" "}
          <button type="button" className="today-cal__retry" onClick={() => void today.refreshEvents()}>
            Retry
          </button>
        </p>
      )}
      <div ref={gridRef} className="today-cal__grid" style={{ height: DAY_PX * k }}>
        {hourLabels().map((h) => (
          <div key={h.label} className="today-cal__hour" style={{ top: h.top * k }} aria-hidden="true">
            {/* The now label sits in the same gutter: drop an hour label it would cover. */}
            {(now === null || Math.abs(now - h.top) * k > 14) && <span className="today-cal__hour-label">{h.label}</span>}
          </div>
        ))}
        <CalendarEditLayer
          events={events}
          placed={placed}
          current={current}
          addRef={addRef}
          k={k}
          now={today.now}
          accountCanEdit={today.status.canEdit === true}
          suggestion={slot && upNext ? { ...slot, title: upNext.title, minutes: upNext.task.minutes } : null}
          applyEvent={today.applyEvent}
          refresh={today.refreshGoogle}
          onReconnect={onConnect}
          connectNote={connectNote}
        />
        {running !== null && now !== null && upNext && (
          <div
            className="today-cal__upnext"
            style={{ top: now * k, minHeight: nowHeight * k - 2 }}
            title={`On the timer until ${timeLabel(running)} · ${upNext.title}`}
          >
            <span className="today-cal__upnext-tag">Now</span> {upNext.title} · until {timeLabel(running)}
          </div>
        )}
        {now !== null && (
          <div ref={nowRef} className="today-cal__now" style={{ top: now * k }}>
            <span className="today-cal__now-label">{workBehind ? timeLabel(today.now).split(" ")[0] : timeLabel(today.now)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
