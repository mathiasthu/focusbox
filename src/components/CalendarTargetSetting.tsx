import { useEffect, useId, useState } from "react";
import { errorText, getBridge, type WritableCalendar } from "../lib/todayBridge";
import Dropdown, { type DropdownOption } from "./Dropdown";
import { DEFAULT_CALENDAR, getCalendarTarget, setCalendarTarget } from "../lib/calendarEdit";

/**
 * Settings row: which calendar new events (drawn on the day calendar) go into. Lists the
 * calendars the user can edit and saves the pick on this device only
 * (localStorage `focusbox-calendar-target`; never synced). Self-contained: put it in the
 * Today section of Settings, shown only while a calendar is connected.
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
      .catch((e) => alive && setError(errorText(e, "your calendars")));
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
  const two = new Set((calendars ?? []).map((c) => c.source ?? "google")).size > 1;
  const options: DropdownOption[] = (calendars ?? []).map((c) => ({
    value: c.primary ? DEFAULT_CALENDAR : c.id,
    // With two accounts, say which one: both can have a "Home".
    label: `${c.name}${c.primary ? " (main)" : ""}${two && c.source === "icloud" ? " · iCloud" : ""}`,
  }));
  if (calendars && !calendars.some((c) => c.primary)) options.unshift({ value: DEFAULT_CALENDAR, label: "Main calendar" });

  return (
    <div className="setting setting--col">
      <div className="setting__row">
        <label className="setting__label" htmlFor={id}>
          New events go into
        </label>
        <Dropdown
          id={id}
          ariaLabel="New events go into"
          value={shown}
          options={options}
          disabled={!calendars}
          placeholder={error ? "Main calendar" : "Loading…"}
          onChange={pick}
        />
      </div>
      <span className="setting__hint" role={error ? "status" : undefined}>
        {error ?? "Events you draw or drop on the day calendar are added here. Only calendars you can edit are listed."}
      </span>
    </div>
  );
}
