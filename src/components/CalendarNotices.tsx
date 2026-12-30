import type { TodayState } from "../hooks/useToday";
import { connectedSources, SERVICE, signedOutSources, sourceOf } from "../lib/calendarSources";
import { unreadText } from "../lib/todayBridge";

/** What is missing from the day and how to get it back, one line per calendar account. The other
 *  account's events stay up to date meanwhile. */
export default function CalendarNotices({ today, className, button, onConnect, onICloud, connectNote }: {
  today: TodayState;
  className: string;
  button?: string;
  onConnect: () => void;
  onICloud: () => void;
  connectNote: string | null;
}) {
  const on = connectedSources(today.status);
  if (!on.length) return null; // the empty calendar says what to do
  const failed = on.filter((s) => today.eventsFailed.includes(s));
  return (
    <>
      {signedOutSources(today.status).map((s) => (
        <p key={s} className={className} role="status">
          {s === "google" ? "Google" : SERVICE[s]} signed Focusbox out.{" "}
          <button type="button" className={button} onClick={s === "google" ? onConnect : onICloud}>
            Sign in again
          </button>
          {s === "google" && connectNote && <> {connectNote}</>}
        </p>
      ))}
      {failed.length > 0 && (
        <p className={className} role="status">
          Couldn't load {failed.map((s) => SERVICE[s]).join(" and ")}
          {today.events?.some((e) => failed.includes(sourceOf(e))) ? ". Showing the last events" : ""}
          {today.retrying ? ". Trying again…" : "."}{" "}
          <button type="button" className={button} onClick={() => void today.reload()}>
            Retry
          </button>
        </p>
      )}
      {!failed.length && today.unreadCalendars.length > 0 && (
        <p className={className} role="status">
          {unreadText(today.unreadCalendars)}.{" "}
          <button type="button" className={button} onClick={() => void today.refreshEvents()}>
            Retry
          </button>
        </p>
      )}
    </>
  );
}
