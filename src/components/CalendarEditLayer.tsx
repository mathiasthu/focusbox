import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, getBridge } from "../lib/todayBridge";
import {
  dragRange,
  eventKey,
  getCalendarTarget,
  minutesToMs,
  minutesToPx,
  systemZone,
  toRfc3339,
  type MinuteRange,
} from "../lib/calendarEdit";
import { dayStartMs, timeRange, type CalEvent, type Placed } from "../lib/todayCalendar";
import EventCard, { RECONNECT_TEXT } from "./EventCard";

interface Props {
  events: CalEvent[];
  placed: Placed[];
  /** The grid is drawn this many times its natural size (useFillScale in TodayColumn). */
  k: number;
  /** Today's clock (the day the grid shows). */
  now: number;
  /** Google editing is granted (status.canEdit). */
  accountCanEdit: boolean;
  /** Re-read the events after a create or delete. */
  refresh: () => Promise<void>;
  onReconnect: () => void;
  connecting: boolean;
}

interface Draft extends MinuteRange {
  title: string;
  saving: boolean;
}

interface Note {
  kind: "reconnect" | "error";
  text: string;
  /** Pixels from the top of the grid. */
  top: number;
}

const DRAFT_MIN_PX = 24;

/**
 * Everything on the day grid that reads or changes real events: the event blocks (buttons
 * that open a card), dragging on empty time to draw a new block with a title field, and the
 * messages for a failed save or for Google editing not granted. Rendered inside the grid.
 * Events, the suggested-task block and the now line sit above the drag surface, so a drag
 * only ever starts on empty time.
 */
export default function CalendarEditLayer({ events, placed, k, now, accountCanEdit, refresh, onReconnect, connecting }: Props) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; y0: number } | null>(null);
  const [sweep, setSweep] = useState<MinuteRange | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [open, setOpen] = useState<{ key: string; event: CalEvent; anchor: DOMRect; opener: HTMLElement } | null>(null);
  // Deleted this session: hidden at once, whatever the reload shows meanwhile.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const saving = useRef(false);

  const byKey = new Map(events.map((e) => [eventKey(e), e]));

  const closeCard = useCallback(() => {
    setOpen((o) => {
      o?.opener.focus({ preventScroll: true });
      return null;
    });
  }, []);

  // An error message goes away by itself.
  useEffect(() => {
    if (note?.kind !== "error") return;
    const id = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(id);
  }, [note]);

  // Escape clears the message (the card and the title field handle their own).
  useEffect(() => {
    if (!note) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setNote(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [note]);

  function yOf(e: React.PointerEvent): number {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return e.clientY - (rect?.top ?? 0);
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || saving.current) return;
    setOpen(null);
    setNote(null);
    // A new drag replaces a title field that was left open, with or without text.
    setDraft(null);
    drag.current = { id: e.pointerId, y0: yOf(e) };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    setSweep(dragRange(d.y0, yOf(e), k));
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setSweep(null);
    // No travel is a plain click: nothing happens.
    const range = dragRange(d.y0, yOf(e), k);
    if (!range) return;
    if (!accountCanEdit) {
      setNote({ kind: "reconnect", text: RECONNECT_TEXT, top: minutesToPx(range.start, k) });
      return;
    }
    setDraft({ ...range, title: "", saving: false });
  }

  function onPointerCancel() {
    drag.current = null;
    setSweep(null);
  }

  async function create(d: Draft) {
    const title = d.title.trim();
    if (!title) {
      setDraft(null);
      return;
    }
    if (saving.current) return;
    saving.current = true;
    setDraft({ ...d, title, saving: true });
    const top = minutesToPx(d.start, k);
    try {
      const b = await getBridge();
      const day = dayStartMs(now);
      await b.calendarCreate(
        getCalendarTarget(),
        title,
        toRfc3339(minutesToMs(day, d.start)),
        toRfc3339(minutesToMs(day, d.end)),
        systemZone(),
      );
    } catch (e) {
      saving.current = false;
      setDraft(null);
      const code = String(e ?? "");
      setNote(
        code === "no_edit_scope"
          ? { kind: "reconnect", text: RECONNECT_TEXT, top }
          : { kind: "error", text: `Couldn't add the event. ${errorText(e, "Google Calendar")}`, top },
      );
      return;
    }
    // Saved. The block stays until the reload shows the real event under it.
    try {
      await refresh();
    } catch {
      /* the next refresh picks it up */
    }
    saving.current = false;
    setDraft(null);
  }

  async function removeEvent(ev: CalEvent) {
    const b = await getBridge();
    await b.calendarDelete(ev.calendarId ?? "", ev.id);
    setGone((g) => new Set(g).add(eventKey(ev)));
    setOpen(null);
    try {
      await refresh();
    } catch {
      /* the event is hidden already */
    }
  }

  function toggleCard(p: Placed, btn: HTMLElement) {
    const ev = byKey.get(eventKey(p));
    if (!ev) return;
    const key = eventKey(ev);
    if (open?.key === key) {
      closeCard();
      return;
    }
    setNote(null);
    setDraft((d) => (d?.saving ? d : null));
    setOpen({ key, event: ev, anchor: (btn.closest("li") ?? btn).getBoundingClientRect(), opener: btn });
  }

  const visible = placed.filter((p) => !gone.has(eventKey(p)));
  const block = draft ?? sweep;
  const blockTop = block ? minutesToPx(block.start, k) : 0;
  const blockHeight = block ? Math.max(DRAFT_MIN_PX, minutesToPx(block.end, k) - blockTop - 1) : 0;

  return (
    <>
      <div
        ref={surfaceRef}
        className="today-cal__surface"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      />
      <ul className="today-cal__events" aria-label="Today's events">
        {visible.map((p) => (
          <li
            key={eventKey(p) + p.top}
            className={`today-cal__event today-tint-${p.tint}${p.height * k < 30 ? " today-cal__event--short" : ""}`}
            style={{
              top: p.top * k,
              height: p.height * k - 2,
              left: `calc(${(p.col / p.cols) * 100}% + 4px)`,
              width: `calc(${100 / p.cols}% - 8px)`,
            }}
          >
            <button
              type="button"
              className="today-cal__event-btn"
              data-cal-event=""
              aria-haspopup="dialog"
              aria-expanded={open?.key === eventKey(p)}
              title={`${p.title} · ${p.time}`}
              onClick={(e) => toggleCard(p, e.currentTarget)}
            >
              <span className="today-cal__event-title">{p.title}</span>
              {p.height * k >= 40 && <span className="today-cal__event-time">{p.time}</span>}
            </button>
          </li>
        ))}
      </ul>
      {block && (
        <div
          className={`today-cal__draft${draft?.saving ? " today-cal__draft--saving" : ""}${draft ? "" : " today-cal__draft--sweep"}`}
          style={{ top: blockTop, height: blockHeight }}
          aria-busy={draft?.saving || undefined}
        >
          {draft && !draft.saving && (
            <input
              className="today-cal__draft-input"
              type="text"
              autoFocus
              maxLength={500}
              placeholder="New event"
              aria-label={`New event, ${timeRangeLabel(draft, now)}`}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void create(draft);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setDraft(null);
                }
              }}
              onBlur={() => draft.title.trim() === "" && setDraft(null)}
            />
          )}
          {draft?.saving && <span className="today-cal__draft-title">{draft.title}</span>}
          {draft && <span className="today-cal__draft-time">{timeRangeLabel(draft, now)}</span>}
        </div>
      )}
      {note && (
        <div className={`today-cal__note today-cal__note--${note.kind}`} style={{ top: note.top }} role={note.kind === "error" ? "alert" : "status"}>
          <span>{note.text}</span>
          {note.kind === "reconnect" && (
            <button type="button" className="btn btn--primary today-cal__note-btn" onClick={onReconnect}>
              Reconnect Google
            </button>
          )}
          {note.kind === "reconnect" && connecting && <span className="today-cal__note-sub">Finish signing in in your browser. Closed it? Tap the button again.</span>}
        </div>
      )}
      {open && (
        <EventCard
          key={open.key}
          event={open.event}
          anchor={open.anchor}
          accountCanEdit={accountCanEdit}
          onClose={closeCard}
          onDelete={() => removeEvent(open.event)}
          onReconnect={onReconnect}
          connecting={connecting}
        />
      )}
    </>
  );
}

function timeRangeLabel(r: MinuteRange, now: number): string {
  const day = dayStartMs(now);
  return timeRange(minutesToMs(day, r.start), minutesToMs(day, r.end));
}
