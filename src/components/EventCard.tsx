import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { getBridge, errorText } from "../lib/todayBridge";
import { deleteConfirmText, eventActions, guestsLabel, htmlToText, isHttpUrl } from "../lib/calendarEdit";
import { timeRange, type CalEvent } from "../lib/todayCalendar";

export const RECONNECT_TEXT = "To add, move or delete events, reconnect Google";

const CARD_W = 288;
const GAP = 8;
const EDGE = 8;

interface Props {
  event: CalEvent;
  /** Where the event is on screen: the card opens beside it. */
  anchor: DOMRect;
  /** Google editing is granted (status.canEdit). */
  accountCanEdit: boolean;
  onClose: () => void;
  /** Delete the event. Rejects with an error code when it fails. */
  onDelete: () => Promise<void>;
  onReconnect: () => void;
  connecting: boolean;
}

/** A small card with an event's details. Plain text only: Google descriptions can hold HTML. */
export default function EventCard({ event, anchor, accountCanEdit, onClose, onDelete, onReconnect, connecting }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { canDelete, needsReconnect } = eventActions(event, accountCanEdit);
  const notes = htmlToText(event.description ?? "");
  const start = Date.parse(event.start);
  const end = Date.parse(event.end);
  const when = event.allDay ? "All day" : Number.isFinite(start) && Number.isFinite(end) ? timeRange(start, end) : "";
  const link = isHttpUrl(event.htmlLink) ? event.htmlLink : null;

  // Beside the event (right of it, else left), kept inside the window.
  useLayoutEffect(() => {
    const card = ref.current;
    if (!card) return;
    const h = card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = anchor.right + GAP;
    if (left + CARD_W > vw - EDGE) left = Math.max(EDGE, anchor.left - GAP - CARD_W);
    if (left + CARD_W > vw - EDGE) left = Math.max(EDGE, vw - EDGE - CARD_W);
    const top = Math.min(Math.max(EDGE, anchor.top), Math.max(EDGE, vh - EDGE - h));
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  }, [anchor, confirming, error, notes]);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);

  // Escape, a click outside, a scroll or a resize close it. Clicks on an event button are
  // left to that button, which opens its own card (or closes this one if it is the same).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (ref.current?.contains(t)) return;
      if (t?.closest?.("[data-cal-event]")) return;
      onClose();
    };
    const onScroll = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose]);

  async function doDelete() {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (e) {
      setError(errorText(e, "Google Calendar"));
      setConfirming(false);
      setBusy(false);
    }
  }

  async function openLink() {
    if (!link) return;
    try {
      await (await getBridge()).calendarOpen(link);
    } catch (e) {
      setError(errorText(e, "Google Calendar"));
    }
  }

  return createPortal(
    <div
      ref={ref}
      className="cal-card"
      role="dialog"
      aria-label={`Event: ${event.title}`}
      tabIndex={-1}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width: CARD_W }}
    >
      <h3 className="cal-card__title">{event.title}</h3>
      {when && <p className="cal-card__when">{when}</p>}
      {guestsLabel(event.guests) && (
        <p className="cal-card__meta">{guestsLabel(event.guests)}. They get an email if you move or delete this.</p>
      )}
      {event.calendarName && <p className="cal-card__meta">{event.calendarName}</p>}
      {event.location && <p className="cal-card__meta cal-card__location">{event.location}</p>}
      {notes && <p className="cal-card__notes">{notes}</p>}
      {link && (
        <button type="button" className="cal-card__link" onClick={() => void openLink()}>
          Open in Google Calendar
        </button>
      )}
      {needsReconnect && (
        <div className="cal-card__reconnect">
          <p className="cal-card__hint">{RECONNECT_TEXT}</p>
          <button type="button" className="btn btn--primary cal-card__btn" onClick={onReconnect}>
            Reconnect Google
          </button>
          {connecting && (
            <p className="cal-card__hint" role="status">
              Finish signing in in your browser. Closed it? Tap the button again.
            </p>
          )}
        </div>
      )}
      {canDelete && !confirming && (
        <button type="button" className="cal-card__delete" onClick={() => setConfirming(true)}>
          Delete
        </button>
      )}
      {canDelete && confirming && (
        <div className="cal-card__confirm" role="group" aria-label="Confirm delete">
          <p className="cal-card__hint">
            {deleteConfirmText(event.id, event.guests)}
          </p>
          <div className="cal-card__row">
            <button type="button" className="btn cal-card__btn cal-card__btn--danger" disabled={busy} onClick={() => void doDelete()} autoFocus>
              {busy ? "Deleting…" : "Delete"}
            </button>
            <button type="button" className="btn btn--ghost cal-card__btn" disabled={busy} onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="cal-card__error" role="alert">
          {error}
        </p>
      )}
    </div>,
    document.body,
  );
}
