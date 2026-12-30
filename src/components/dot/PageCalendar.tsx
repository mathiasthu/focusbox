import { useCallback, useEffect, useRef, useState } from "react";
import type { TodayState } from "../../hooks/useToday";
import { eventsAfterEdit } from "../../lib/eventEdit";
import { dayWindow } from "../../lib/todayCalendar";
import { getBridge, type DayEvents } from "../../lib/todayBridge";
import type { RankedTask } from "../../lib/todayRank";
import { DayCalendar } from "../TodayColumn";
import { PlusIcon } from "../icons";
import type { WholeDay } from "./DayPage";

type Props = NonNullable<WholeDay["calendar"]> & {
  date: number;
  current: boolean;
  upNext: RankedTask | null;
};

/** The page keys this component by date. Browsing must never replace the events
 * used by the timer, the suggestion and the rest of Today. */
export default function PageCalendar({ date, current, today, upNext, onConnect, connectNote }: Props) {
  const add = useRef<(() => void) | null>(null);
  const [other, setOther] = useState<DayEvents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const connected = today.status?.google === "connected";

  const read = useCallback(async () => {
    const id = ++request.current;
    try {
      const { timeMin, timeMax } = dayWindow(date);
      const data = await (await getBridge()).events(timeMin, timeMax);
      if (id === request.current) {
        setOther(data);
        setError(null);
      }
      return null;
    } catch (e) {
      if (id === request.current) setError(String(e));
      return String(e);
    }
  }, [date]);
  // A reconnect renews the status even when its fields look unchanged.
  // Refresh this date's permissions and version along with today's events.
  useEffect(() => {
    if (!current && connected) void read();
    return () => { request.current++; };
  }, [current, connected, today.status, read]);

  const refresh = async () => { await read(); };
  const displayed: TodayState = current ? today : {
    ...today,
    now: date,
    events: other?.events ?? null,
    eventsError: error,
    unreadCalendars: other?.unread ?? [],
    retrying: false,
    reload: refresh,
    refreshEvents: read,
    // An edit here can also add, change or remove an event on today's calendar.
    refreshGoogle: async () => { await Promise.all([read(), today.refreshEvents()]); },
    applyEvent: ev => {
      request.current++;
      setOther(prev => prev && { ...prev, events: eventsAfterEdit(prev.events, ev, date) });
      today.applyEvent(ev);
    },
  };
  // Keep the grid mounted across midnight while the original day's events reload.
  const startedToday = useRef(current);
  const waiting = !current && !other && !startedToday.current;
  return (
    <>
      <div className="dt-cal-head">
        <h2>Calendar</h2>
        {connected && !waiting && (
          <button className="iconbtn" type="button" title="Add an event" aria-label="Add an event" onClick={() => add.current?.()}>
            <PlusIcon size={20} />
          </button>
        )}
      </div>
      <div className="dt-cal-scroll">
        {waiting ? (
          <p className="dt-cal-wait" role="status">
            {error ? <>Couldn’t load this day. <button className="today-cal__retry" onClick={refresh}>Retry</button></> : "Loading calendar…"}
          </p>
        ) : (
          <div className="today-col">
            <DayCalendar today={displayed} upNext={current ? upNext : null} nowUntil={null}
              onConnect={onConnect} connectNote={connectNote} wholeDay current={current} addRef={add} />
          </div>
        )}
      </div>
    </>
  );
}
