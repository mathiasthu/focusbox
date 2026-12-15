import { useEffect, useId, useState } from "react";
import { errorText, getBridge, type WritableCalendar } from "../lib/todayBridge";
import { DEFAULT_CALENDAR, getCalendarTarget, setCalendarTarget } from "../lib/calendarEdit";

/**
 * Settings row: which calendar new events (drawn on the day calendar) go into. Lists the
 * calendars the user can edit and saves the pick on this device only
 * (localStorage `focusbox-calendar-target`; never synced). Self-contained: put it in the
 * Today section of Settings, shown only while Google is connected.
 */
export default function CalendarTargetSetting() {
  const id = useId();
  const [calendars, setCalendars] = useState<WritableCalendar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [value, setValue] = useState(getCalendarTarget);

  useEffect(() => {
    let alive = true;
    getBridge()
      .then((b) => b.calendarWritable())
      .then((list) => alive && setCalendars(list))
      .catch((e) => alive && setError(errorText(e, "Google Calendar")));
    return () => {
      alive = false;
    };
  }, []);

  function pick(next: string) {
    setValue(next);
    setCalendarTarget(next);
  }

  // The saved calendar may be gone (or not editable any more): show it as the main one,
  // which is what new events then use.
  const known = calendars?.some((c) => c.id === value) ?? false;
  const shown = known ? value : DEFAULT_CALENDAR;
  const primary = calendars?.find((c) => c.primary);

  return (
    <div className="setting setting--col">
      <div className="setting__row">
        <label className="setting__label" htmlFor={id}>
          New events go into
        </label>
        <select
          id={id}
          className="account__input"
          value={shown}
          disabled={!calendars}
          onChange={(e) => pick(e.target.value)}
        >
          {!calendars && <option value={DEFAULT_CALENDAR}>Loading…</option>}
          {calendars && !primary && <option value={DEFAULT_CALENDAR}>Main calendar</option>}
          {calendars?.map((c) => (
            <option key={c.id} value={c.primary ? DEFAULT_CALENDAR : c.id}>
              {c.primary ? `${c.name} (main)` : c.name}
            </option>
          ))}
        </select>
      </div>
      <span className="setting__hint" role={error ? "status" : undefined}>
        {error ?? "Events you draw on the day calendar are added here. Only calendars you can edit are listed."}
      </span>
    </div>
  );
}
