import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { deleteConfirmText, guestsLabel, isHttpUrl, isRepeatingInstance } from "../lib/calendarEdit";
import { canEditEvent, draftFor, eventPatch, outsideCalendarHours, sameVersion, shiftDate, type EditableEvent, type EventDraft } from "../lib/eventEdit";
import { parseClock } from "../lib/taskSchedule";
import { errorText, getBridge, type CalendarChanges } from "../lib/todayBridge";
import type { CalEvent } from "../lib/todayCalendar";
import { CALENDAR_APP, SERVICE, sourceOf } from "../lib/calendarSources";
import { Calendar, displayDay, SchedulePicker } from "./SchedulePicker";
import { CalendarDaysIcon, ExternalLinkIcon, TrashIcon } from "./icons";
import "./TaskSchedule.css";
import "./EventEditor.css";

interface Props {
  event: EditableEvent;
  latest: CalEvent | undefined;
  anchor: DOMRect;
  accountCanEdit: boolean;
  onClose(): void;
  onDelete(): Promise<void>;
  onSave(changes: CalendarChanges, notifyGuests: boolean): Promise<void>;
  onReconnect(): void;
  onRefresh(): Promise<void>;
  connectNote: string | null;
}

type Confirmation = "delete" | "discard" | "guests";

const messages: Record<string, string> = {
  event_changed: "This event changed. Copy any edits you want to keep, then close and reopen it.",
  guests_changed: "The guest list changed. Reopen this event to check who will get an email.",
  read_only: "You can’t edit this event. Copy any changes you want to keep.",
};

function clock(text: string) {
  const time = parseClock(text);
  if (!time) return text;
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}:${time.slice(3)} ${hour < 12 ? "AM" : "PM"}`;
}

export default function EventEditor({ event, latest, accountCanEdit, anchor, onClose, onDelete, onSave, onReconnect, onRefresh, connectNote }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const reconnectFrom = useRef<CalEvent | null>(null);
  const [original] = useState(() => draftFor(event));
  const [draft, setDraft] = useState(original);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [failure, setFailure] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const result = eventPatch(event, original, draft);
  const dirty = !result.changes || Object.keys(result.changes).length > 0;
  const stale = !sameVersion(event, latest) || failure === "event_changed" || failure === "guests_changed";
  const reconnect = !accountCanEdit || ["no_edit_scope", "reconnect", "not_connected"].includes(failure);
  const readOnly = !latest || !canEditEvent(latest, true) || failure === "read_only";
  const blocked = stale || reconnect || readOnly;
  const link = isHttpUrl(event.htmlLink) ? event.htmlLink : null;
  const guests = guestsLabel(event.guests);
  const account = sourceOf(event);
  const elsewhere = CALENDAR_APP[account];
  const replacesFormatting = draft.description !== original.description && /<\/?[a-z!]/i.test(event.description ?? "");

  useLayoutEffect(() => {
    const card = dialog.current!;
    card.showModal();
    const position = () => {
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      const right = anchor.right + 8;
      const left = right + w <= innerWidth - 8 ? right : anchor.left - 8 - w;
      card.style.left = Math.max(8, Math.min(innerWidth - w - 8, left)) + "px";
      card.style.top = Math.max(8, Math.min(innerHeight - h - 8, anchor.top)) + "px";
    };
    position();
    card.focus({ preventScroll: true });
    const resize = new ResizeObserver(position);
    resize.observe(card);
    window.addEventListener("resize", position);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", position);
      card.close();
    };
  }, [anchor]);

  useLayoutEffect(() => {
    if (confirm) keep.current?.focus();
  }, [confirm]);

  useLayoutEffect(() => {
    if (!connectNote && reconnectFrom.current && accountCanEdit && latest && latest !== reconnectFrom.current) {
      reconnectFrom.current = null;
      setFailure("");
    }
  }, [accountCanEdit, connectNote, latest]);

  function close() {
    onClose();
    if (stale) void onRefresh().catch(() => {});
  }

  function cancel() {
    if (pending.current) return;
    if (confirm) {
      setConfirm(null);
      dialog.current?.focus({ preventScroll: true });
    } else if (dirty) setConfirm("discard");
    else close();
  }

  function edit(changes: Partial<EventDraft>) {
    if (!blocked && !pending.current) setFailure("");
    setDraft({ ...draft, ...changes });
  }

  async function submit(action: "save" | "delete") {
    if (pending.current || blocked) return;
    if (action === "delete" && (dirty || confirm !== "delete")) return;
    if (action === "save") {
      if (!dirty || (confirm && confirm !== "guests")) return;
      if (!result.changes) {
        setSubmitted(true);
        dialog.current?.querySelector<HTMLElement>(`[name="${result.field}"]`)?.focus();
        return;
      }
      if (guests && confirm !== "guests") {
        setConfirm("guests");
        return;
      }
    }
    pending.current = true;
    setBusy(action);
    setFailure("");
    try {
      if (action === "delete") await onDelete();
      else await onSave(result.changes!, confirm === "guests");
    } catch (e) {
      setFailure(String(e || "unknown"));
      setConfirm(null);
      setBusy(null);
      pending.current = false;
      dialog.current?.focus({ preventScroll: true });
    }
  }

  async function openLink() {
    if (!link) return;
    try {
      await (await getBridge()).calendarOpen(link);
    } catch {
      if (!pending.current) setFailure(code => code || "open_failed");
    }
  }

  function invalid(field: keyof EventDraft) {
    return submitted && result.field === field
      ? { "aria-invalid": true, "aria-describedby": "event-validation" } as const : {};
  }

  function when(edge: "start" | "end", label: string) {
    const day = edge === "start" ? draft.startDay : draft.endDay;
    return <div className="event-editor__when">
      <label htmlFor={"event-" + edge}>{label}</label>
      <SchedulePicker id={"event-" + edge + "-date"} label={label + " date"} value={displayDay(day)}>
        {closePicker => <Calendar value={day} choose={value => {
          if (value) edit(edge === "start" ? shiftDate(draft, value) : { endDay: value });
          closePicker();
        }} />}
      </SchedulePicker>
      <input id={"event-" + edge} name={edge} aria-label={label + " time"} autoComplete="off" spellCheck={false}
        value={draft[edge]} onChange={e => edit({ [edge]: e.target.value })}
        onBlur={e => edit({ [edge]: clock(e.target.value) })} {...invalid(edge)} />
    </div>;
  }

  const problem = reconnect ? account === "google" ? "Reconnect Google to edit this event."
      : "iCloud signed Focusbox out. Copy any edits you want to keep, then sign in again in Settings, Connections."
    : stale ? messages[failure === "guests_changed" ? failure : "event_changed"]
    : readOnly ? messages.read_only
    : failure === "open_failed" ? "Couldn’t open Google Calendar."
    : failure ? errorText(failure, SERVICE[account]) + ". Try again." : "";

  return createPortal(
    <dialog ref={dialog} className="cal-card event-editor" aria-label={`Edit event: ${event.title}`}
      onCancel={e => { e.preventDefault(); cancel(); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !confirm &&
          (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
          e.preventDefault();
          void submit("save");
        }
      }}
      onClick={e => {
        if (e.target !== e.currentTarget) return;
        const bounds = e.currentTarget.getBoundingClientRect();
        if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) cancel();
      }}
    >
      <fieldset disabled={!!busy || !!confirm}>
        <div className="event-editor__header">
          <CalendarDaysIcon />
          <span title={event.calendarName}>{event.calendarName || "Calendar"}</span>
          {guests && <small>{guests}</small>}
          {link && <button type="button" className="iconbtn" title="Open in Google Calendar" aria-label="Open in Google Calendar"
            onClick={() => void openLink()}><ExternalLinkIcon size={15} /></button>}
        </div>
        <label className="event-editor__title">Title
          <input name="title" autoComplete="off" placeholder="Event title" value={draft.title}
            onChange={e => edit({ title: e.target.value })} {...invalid("title")} />
        </label>
        <div className="event-editor__dates">
          {when("start", "Start")}
          {when("end", "End")}
        </div>
        <label>Location
          <input name="location" autoComplete="off" value={draft.location} readOnly={event.locationTruncated}
            placeholder="Add location" onChange={e => edit({ location: e.target.value })} {...invalid("location")} />
        </label>
        <label>Notes
          <textarea name="description" rows={3} value={draft.description} readOnly={event.descriptionTruncated}
            placeholder="Add notes" onChange={e => edit({ description: e.target.value })} {...invalid("description")} />
        </label>
        {isRepeatingInstance(event.id) && <p className="cal-card__hint">Only this occurrence will change.</p>}
        {event.locationTruncated && <p className="cal-card__hint">Only part of the location is shown. Edit it in {elsewhere}.</p>}
        {event.descriptionTruncated && <p className="cal-card__hint">Only part of the notes is shown. Edit them in {elsewhere}.</p>}
      </fieldset>
      <footer>
        {result.changes && !confirm && !problem && outsideCalendarHours(result.changes) &&
          <p role="status" className="cal-card__hint">This time is outside the 8 AM–10 PM view. The event will still appear in {elsewhere}.</p>}
        {replacesFormatting && !confirm && !problem && !result.error &&
          <p className="cal-card__hint" role="status">Saving these notes will replace the original formatting and links with plain text.</p>}
        {problem && <p className="cal-card__error" role="alert">{problem}</p>}
        {submitted && result.error && <p className="cal-card__error" id="event-validation" role="alert">{result.error}</p>}
        {reconnect && account === "google" && !confirm && <div>
          <button type="button" className="btn btn--sm" onClick={() => {
            reconnectFrom.current = latest ?? event;
            onReconnect();
          }}>Reconnect Google</button>
          {connectNote && <p role="status">{connectNote}</p>}
        </div>}
        {confirm ? <>
          <p role="alert">{confirm === "delete" ? deleteConfirmText(event.id, event.guests)
            : confirm === "guests" ? `Save changes and email ${guests}?` : "Discard your changes?"}</p>
          <div className="event-editor__actions">
            {confirm === "discard" ?
              <button type="button" className="btn btn--sm cal-card__btn--danger" onClick={close}>Discard</button>
              : confirm === "delete" ?
                <button type="button" className="btn btn--sm cal-card__btn--danger" disabled={!!busy || blocked}
                  onClick={() => void submit("delete")}>{busy ? "Deleting…" : "Delete"}</button>
                : <button type="button" className="btn btn--sm btn--primary" disabled={!!busy || blocked}
                  onClick={() => void submit("save")}>{busy ? "Saving…" : "Save and email"}</button>}
            {/* A double click on Save must never confirm an email to guests. */}
            <button type="button" ref={keep} className="btn btn--sm btn--ghost" disabled={!!busy} onClick={cancel}>
              {confirm === "delete" ? "Keep it" : "Keep editing"}
            </button>
          </div>
        </> : <div className="event-editor__actions">
          <button type="button" className="iconbtn event-editor__delete" aria-label="Delete event"
            title={dirty ? "Save or discard edits before deleting" : "Delete event"} disabled={!!busy || dirty || blocked}
            onClick={() => setConfirm("delete")}><TrashIcon /></button>
          <button type="button" className="btn btn--sm btn--ghost" disabled={!!busy} onClick={cancel}>Cancel</button>
          <button type="button" className="btn btn--sm btn--primary" disabled={!!busy || !dirty || blocked}
            onClick={() => void submit("save")}>{busy ? "Saving…" : "Save"}</button>
        </div>}
      </footer>
    </dialog>,
    document.body,
  );
}
