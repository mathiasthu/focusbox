import { useCallback, useEffect, useRef, useState } from "react";
import type { TodayState } from "../../hooks/useToday";
import { eventsAfterEdit } from "../../lib/eventEdit";
import { dayWindow } from "../../lib/todayCalendar";
import { getBridge } from "../../lib/todayBridge";
import { connectedSources, failedSources, NO_DAYS, onlyFrom, readAccounts, withAnswer, type AccountDays, type CalendarSource } from "../../lib/calendarSources";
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
export default function PageCalendar({ date, current, today, upNext, onConnect, onICloud, connectNote }: Props) {
  const add = useRef<(() => void) | null>(null);
  const [other, setOther] = useState<AccountDays>(NO_DAYS);
  const request = useRef(0);
  const sources = connectedSources(today.status);
  const connected = sources.length > 0;
  const asked = sources.join();

  const read = useCallback(async () => {
    const id = ++request.current;
    const { timeMin, timeMax } = dayWindow(date);
    const from = asked.split(",").filter(Boolean) as CalendarSource[];
    setOther(prev => onlyFrom(prev, from));
    const codes = await readAccounts(await getBridge(), timeMin, timeMax, from, (source, answer) => {
      if (id === request.current) setOther(prev => withAnswer(prev, source, answer));
    });
    return codes[0] ?? null;
  }, [date, asked]);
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
    events: other.events,
    eventsFailed: failedSources(other),
    unreadCalendars: Object.values(other.unread).flat(),
    retrying: false,
    reload: refresh,
    refreshEvents: read,
    // An edit here can also add, change or remove an event on today's calendar.
    refreshGoogle: async () => { await Promise.all([read(), today.refreshEvents()]); },
    applyEvent: ev => {
      request.current++;
      setOther(prev => prev.events ? { ...prev, events: eventsAfterEdit(prev.events, ev, date) } : prev);
      today.applyEvent(ev);
    },
  };
  // Keep the grid mounted across midnight while the original day's events reload.
  const startedToday = useRef(current);
  const waiting = !current && !other.events && !startedToday.current;
  const error = failedSources(other).length >= sources.length;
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
              onConnect={onConnect} onICloud={onICloud} connectNote={connectNote} wholeDay current={current} addRef={add} />
          </div>
        )}
      </div>
    </>
  );
}
