import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { SUGGESTION, useCalendarDrag, type Moving } from "../hooks/useCalendarDrag";
import { errorText, getBridge, type CalendarChanges } from "../lib/todayBridge";
import { canEditEvent, editedEvent, sameVersion, type EditableEvent } from "../lib/eventEdit";
import { SERVICE, sourceOf as accountOf, type CalendarSource } from "../lib/calendarSources";
import {
  dragRange,
  endsOnGrid,
  startsOnGrid,
  eventKey,
  eventTitle,
  guestsLabel,
  minutesToMs,
  minutesToPx,
  moveBlocker,
  suggestedMinutes,
  systemZone,
  toRfc3339,
  type MinuteRange,
  type ResizeEdge,
} from "../lib/calendarEdit";
import { DAY_END_HOUR, dayStartMs, minToPx, minutesIntoDay, timeLabel, timeRange, type CalEvent, type Placed } from "../lib/todayCalendar";
import EventCard, { RECONNECT_TEXT } from "./EventCard";
import UndoToast from "./UndoToast";
import { CalendarDaysIcon, CoffeeIcon, FootprintsIcon, HeadphonesIcon, UsersIcon, UtensilsIcon } from "./icons";
import { eventDraftRange } from "../lib/dayPlanner";

/** Up next's suggested slot: drawn here so it can be dragged to a time and become an event. */
export interface Suggestion {
  title: string;
  /** The task's own estimate, when it has one. */
  minutes: number | null;
  start: number;
  /** Natural pixels (before the fill scale k). */
  top: number;
  height: number;
  tight: boolean;
  lane: Pick<Placed, "col" | "cols"> | null;
}

interface Props {
  addRef?: Ref<() => void>;
  current?: boolean;
  events: CalEvent[];
  onCardChange(open: boolean): void;
  placed: Placed[];
  /** The grid is drawn this many times its natural size (useFillScale in TodayColumn). */
  k: number;
  /** Today's clock (the day the grid shows). */
  now: number;
  /** Events of that account can be added, changed and deleted. */
  canEdit: (account: CalendarSource) => boolean;
  /** Where a new event goes. */
  target: () => { calendarId: string; source: CalendarSource };
  suggestion: Suggestion | null;
  /** Show a created or moved event at once, before the reload. */
  applyEvent: (ev: CalEvent) => void;
  /** Re-read the events after a change. */
  refresh: () => Promise<void>;
  onReconnect: () => void;
  connectNote: string | null;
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

/** Why nothing can be changed there, and the way back in. iCloud's is a form in Settings. */
const signIn = (account: CalendarSource, top: number): Note =>
  account === "google" ? { kind: "reconnect", text: RECONNECT_TEXT, top } : { kind: "error", text: `${errorText("reconnect", "iCloud")}.`, top };

const DRAFT_MIN_PX = 24;
/** A saved event's block waits this long for the reload, then the next change can start. */
const RELOAD_WAIT_MS = 4000;
const UNDO_MS = 8000;

/**
 * Everything on the day grid that reads or changes real events: the event blocks (buttons
 * that open a card, dragged up or down to another time, or by either edge to another
 * length), the suggested block (dragged to a
 * time to become an event), dragging on empty time to draw a new block with a title field,
 * and the messages for a failed save or for Google editing not granted. Inside the grid.
 * Events, the suggested-task block and the now line sit above the drag surface, so a drag
 * only ever starts on empty time.
 */
export default function CalendarEditLayer({
  addRef,
  current = true,
  events,
  onCardChange,
  placed,
  k,
  now,
  canEdit,
  target,
  suggestion,
  applyEvent,
  refresh,
  onReconnect,
  connectNote,
}: Props) {
  const draftRef = useRef<HTMLInputElement>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ id: number; y0: number } | null>(null);
  const [sweep, setSweep] = useState<MinuteRange | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [open, setOpen] = useState<{ key: string; event: CalEvent; editing: boolean; anchor: DOMRect; opener: HTMLElement } | null>(null);
  // Deleted this session: hidden at once, whatever the reload shows meanwhile.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  // The same for a placed suggestion taken back: by event id alone, because Google lists the
  // "primary" calendar under its own id.
  const [goneIds, setGoneIds] = useState<ReadonlySet<string>>(new Set());
  const saving = useRef(false);
  // The last drag can be taken back for a few seconds.
  const [undo, setUndo] = useState<{ message: string; run: () => void } | null>(null);
  const ghostRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => { onCardChange(!!open); }, [open, onCardChange]);
  const byKey = new Map(events.map((e) => [eventKey(e), e]));
  const day = dayStartMs(now);
  const latest = open ? byKey.get(open.key) : undefined;
  const granted = (ev: CalEvent) => canEdit(accountOf(ev));
  const canAdd = canEdit(target().source);
  const openGranted = !!open && granted(open.event);
  const currentEvent = useRef<CalEvent | undefined>(undefined);
  useLayoutEffect(() => {
    currentEvent.current = latest;
    // A reconnect or the first read after a move can make the details editable.
    // Once editing starts, keep that snapshot through refreshes and sign-in failures.
    if (open && !open.editing && latest && canEditEvent(latest, openGranted) &&
      (!open.event.etag || sameVersion(open.event, latest))) {
      setOpen({ ...open, event: latest, editing: true });
    }
    return () => { currentEvent.current = undefined; };
  }, [openGranted, latest, open]);
  const topOf = (ms: number) => minToPx(minutesIntoDay(ms, now)) * k;

  const { moving, setMoving, bind, wasDrag } = useCalendarDrag({
    k,
    yOf,
    onStart: (key) => {
      if (saving.current) return false;
      setOpen(null);
      setNote(null);
      setDraft(null);
      const ev = byKey.get(key);
      const why = key === SUGGESTION ? (canAdd ? null : "reconnect") : ev ? moveBlocker(ev, granted(ev), day) : "read_only";
      if (why === null) return true;
      const top = Math.max(0, key === SUGGESTION ? (suggestion?.top ?? 0) * k : topOf(Date.parse(ev?.start ?? "")) || 0);
      setNote(
        why === "reconnect"
          ? signIn(ev ? accountOf(ev) : target().source, top)
          : {
              kind: "error",
              text:
                why === "not_yours"
                  ? "Only the organiser can change this event."
                  : why === "other_day"
                    ? "This event started on another day. Click it to edit the dates and times."
                    : "This calendar is read-only, so the event can't be changed here.",
              top,
            },
      );
      return false;
    },
    onDrop: (m) => {
      // Back where it was is a change of mind, for the suggested block too.
      if (m.to.start === m.from.start && m.to.end === m.from.end) {
        setMoving(null);
        return;
      }
      if (m.key === SUGGESTION) {
        void place(m);
        return;
      }
      const ev = byKey.get(m.key);
      // Never apply the drag to a newer version of the event.
      if (!ev || m.etag !== ev.etag || !canEditEvent(ev, granted(ev)) || moveBlocker(ev, granted(ev), day)) {
        setMoving(null);
        failed("Time unchanged.", "event_changed", topOf(m.from.start));
        void refresh().catch(() => {});
        return;
      }
      // The guests get an email, so that needs a yes first.
      if (ev.guests && ev.guests > 0) setMoving({ ...m, phase: "confirm" });
      else void move(m);
    },
  });

  useEffect(() => {
    if (!undo) return;
    const id = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(id);
  }, [undo]);

  // Follow just the edge being held. Scrolling an entire multi-hour block
  // into view can pull the pointer away from the time being edited.
  const heldTime = moving?.edge === "end" ? moving.to.end : moving?.to.start;
  useLayoutEffect(() => {
    if (heldTime !== undefined) ghostRef.current?.scrollIntoView({ block: "nearest" });
  }, [heldTime]);

  function failed(what: string, e: unknown, top: number, account: CalendarSource = "google") {
    setNote(
      String(e ?? "") === "no_edit_scope"
        ? { kind: "reconnect", text: RECONNECT_TEXT, top }
        : { kind: "error", text: `${what} ${errorText(e, SERVICE[account])}`, top },
    );
  }

  /** Use the same version and guest checks as the event editor. Undo is a
   * second conditional edit, bound to the version returned by the first. */
  async function sendMove(ev: EditableEvent, start: string, end: string, notify: boolean) {
    const bridge = await getBridge();
    const etag = await bridge.calendarUpdate(ev.calendarId, ev.id, ev.etag, { start, end, timeZone: systemZone() }, notify);
    const changed = { ...ev, start, end, etag: etag ?? undefined };
    applyEvent(changed);
    return changed;
  }

  async function move(m: Moving) {
    if (saving.current) return;
    const ev = byKey.get(m.key);
    saving.current = true;
    setMoving({ ...m, phase: "saving" });
    try {
      if (!ev || ev.etag !== m.etag || !canEditEvent(ev, granted(ev)) || moveBlocker(ev, granted(ev), day)) {
        throw "event_changed";
      }
      // Preserve the untouched timestamp exactly, including its seconds and offset.
      const start = m.edge === "end" ? ev.start : toRfc3339(m.to.start);
      const end = m.edge === "start" ? ev.end : toRfc3339(m.to.end);
      const saved = await sendMove(ev, start, end, m.phase === "confirm");
      setUndo(null);
      if (!ev.guests && canEditEvent(saved, true)) {
        const when = m.edge === "start" ? "Now starts at " + timeLabel(m.to.start)
          : m.edge === "end" ? "Now ends at " + timeLabel(m.to.end)
          : "Moved to " + timeLabel(m.to.start);
        setUndo({
          message: when,
          run: () => void takeBack(async () => { await sendMove(saved, ev.start, ev.end, false); },
            "Couldn't change it back.", m.to.start, accountOf(ev)),
        });
      }
    } catch (e) {
      failed(m.edge ? "Couldn't change the event." : "Couldn't move the event.", e, Math.max(0, topOf(m.from.start)), accountOf(ev));
    } finally {
      saving.current = false;
      setMoving(null);
      void refresh().catch(() => {});
    }
  }

  /** The suggested block was dropped on a time: it becomes a real event there. */
  async function place(m: Moving) {
    if (saving.current) return;
    saving.current = true;
    setMoving({ ...m, phase: "saving" });
    const { calendarId, source: account } = target();
    const title = eventTitle(m.title);
    const start = toRfc3339(m.to.start);
    const end = toRfc3339(m.to.end);
    try {
      const id = await (await getBridge()).calendarCreate(calendarId, title, start, end, systemZone());
      setUndo(null);
      if (id) {
        const ev: CalEvent = { id, calendarId, title, start, end, allDay: false, calendar: 0, canEdit: true, canMove: true };
        applyEvent(ev);
        setUndo({
          message: `Added at ${timeLabel(m.to.start)}`,
          run: () =>
            void takeBack(
              async () => {
                await (await getBridge()).calendarDelete(calendarId, id);
                setGoneIds((g) => new Set(g).add(id));
              },
              "Couldn't take it back.",
              m.to.start,
              account,
            ),
        });
      }
    } catch (e) {
      failed("Couldn't add the event.", e, Math.max(0, topOf(m.to.start)), account);
    }
    saving.current = false;
    setMoving(null);
    void refresh().catch(() => {});
  }

  async function takeBack(job: () => Promise<void>, what: string, at: number, account: CalendarSource) {
    if (saving.current) return;
    setUndo(null);
    saving.current = true;
    try {
      await job();
    } catch (e) {
      failed(what, e, Math.max(0, topOf(at)), account);
    }
    saving.current = false;
    void refresh().catch(() => {});
  }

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

  // Escape clears the message or the "Move?" question (the card, the title field and a drag
  // handle their own).
  const asking = moving?.phase === "confirm";
  useEffect(() => {
    if (!note && !asking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); // this Escape is used up: the narrow-window drawer stays open
      setNote(null);
      if (asking) setMoving(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [note, asking, setMoving]);

  function yOf(e: React.PointerEvent): number {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return e.clientY - (rect?.top ?? 0);
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || saving.current) return;
    setOpen(null);
    setNote(null);
    setMoving(null);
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
    if (!canAdd) {
      setNote(signIn(target().source, minutesToPx(range.start, k)));
      return;
    }
    setDraft({ ...range, title: "", saving: false });
  }

  function onPointerCancel() {
    drag.current = null;
    setSweep(null);
  }

  useImperativeHandle(addRef, () => () => {
    if (saving.current || moving || drag.current) return;
    if (draftRef.current) {
      draftRef.current.focus();
      draftRef.current.scrollIntoView({ block: "nearest" });
      return;
    }
    const range = eventDraftRange(now, current);
    setOpen(null);
    if (!canAdd) {
      setNote(signIn(target().source, 0));
      surfaceRef.current?.scrollIntoView({ block: "start" });
      return;
    }
    setNote(null);
    setDraft({ ...range, title: "", saving: false });
  });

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
    const { calendarId, source: account } = target();
    try {
      const b = await getBridge();
      await b.calendarCreate(
        calendarId,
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
          : { kind: "error", text: `Couldn't add the event. ${errorText(e, SERVICE[account])}`, top },
      );
      void refresh().catch(() => {}); // a refused sign-in shows
      return;
    }
    // Saved. The block stays until the reload shows the real event under it.
    await Promise.race([refresh().catch(() => {}), new Promise((done) => setTimeout(done, RELOAD_WAIT_MS))]);
    saving.current = false;
    setDraft(null);
  }

  async function saveEvent(ev: CalEvent, changes: CalendarChanges, notifyGuests: boolean) {
    if (saving.current || !canEditEvent(ev, granted(ev))) throw "read_only";
    saving.current = true;
    try {
      const bridge = await getBridge();
      const latest = currentEvent.current;
      if (!latest || !sameVersion(ev, latest)) throw "event_changed";
      if (!canEditEvent(latest, granted(latest))) throw "read_only";
      await bridge.calendarUpdate(ev.calendarId, ev.id, ev.etag, changes, notifyGuests);
      setUndo(null);
      if (sameVersion(ev, currentEvent.current)) applyEvent(editedEvent(ev, changes));
      closeCard();
      void refresh().catch(() => {});
    } finally {
      saving.current = false;
    }
  }

  async function removeEvent(ev: CalEvent) {
    const b = await getBridge();
    if (!sameVersion(ev, currentEvent.current)) throw "event_changed";
    if (!granted(ev) || !currentEvent.current?.canEdit) throw "read_only";
    await b.calendarDelete(ev.calendarId ?? "", ev.id, ev.etag);
    setUndo(null);
    setGone((g) => new Set(g).add(eventKey(ev)));
    closeCard();
    try {
      await refresh();
    } catch {
      /* the event is hidden already */
    }
  }

  function toggleCard(p: Placed, btn: HTMLElement) {
    if (wasDrag() || moving || saving.current) return;
    const ev = byKey.get(eventKey(p));
    if (!ev) return;
    const key = eventKey(ev);
    if (open?.key === key) {
      closeCard();
      return;
    }
    setNote(null);
    setDraft((d) => (d?.saving ? d : null));
    // A click on either grip also opens the editor. Give the dialog one
    // consistent control to return focus to when it closes.
    btn.focus({ preventScroll: true });
    setOpen({ key, event: ev, editing: canEditEvent(ev, granted(ev)), anchor: (btn.closest("li") ?? btn).getBoundingClientRect(), opener: btn });
  }

  const visible = placed.filter((p) => !gone.has(eventKey(p)) && !goneIds.has(p.id));
  const sourceOf = (p: Placed, edge?: ResizeEdge) => {
    const ev = byKey.get(eventKey(p));
    if (!ev) return null;
    return { key: eventKey(p), title: p.title, tint: p.tint, edge, etag: ev.etag,
      from: { start: Date.parse(ev.start), end: Date.parse(ev.end) } };
  };
  function grip(p: Placed, edge: ResizeEdge) {
    const ev = byKey.get(eventKey(p));
    if (!ev || !canEditEvent(ev, granted(ev)) || moveBlocker(ev, granted(ev), day)) return null;
    const onGrid = edge === "start" ? startsOnGrid : endsOnGrid;
    if (!onGrid(Date.parse(ev[edge]), day)) return null;
    return (
      <span
        className={`today-cal__edge today-cal__edge--${edge}`}
        aria-hidden="true"
        title={edge === "start" ? "Drag to change the start time" : "Drag to change the end time"}
        onClick={e => {
          const button = e.currentTarget.parentElement?.querySelector("button");
          if (button) toggleCard(p, button);
        }}
        {...bind(sourceOf(p, edge))}
      />
    );
  }
  // The dragged block, clipped to the grid like the events are.
  const gridPx = minutesToPx(DAY_END_HOUR * 60, k);
  const ghostTop = moving ? Math.max(0, topOf(moving.to.start)) : 0;
  const ghostEnd = moving ? Math.min(gridPx, topOf(moving.to.end)) : 0;
  const ghostHeight = moving ? Math.max(DRAFT_MIN_PX, ghostEnd - ghostTop - 2) : 0;
  const previewTop = moving?.edge === "start" ? Math.max(0, ghostEnd - ghostHeight - 2) : ghostTop;
  const confirmRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const panel = confirmRef.current;
    if (!panel || !asking) return;
    // Prefer the edge the user held. A very long event can leave no space
    // on either side, so keep the entire question inside the scroll area.
    const position = () => {
      const before = previewTop - panel.offsetHeight - 6;
      const after = previewTop + ghostHeight + 6;
      const last = gridPx - panel.offsetHeight;
      const target = moving?.edge === "start" ? (before >= 0 ? before : previewTop + 6)
        : after <= last ? after : Math.min(last, previewTop + ghostHeight - panel.offsetHeight - 6);
      panel.style.top = Math.max(0, Math.min(last, target)) + "px";
      panel.scrollIntoView({ block: "nearest" });
    };
    keepRef.current?.focus({ preventScroll: true });
    position();
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [asking, ghostHeight, gridPx, moving?.edge, previewTop]);

  // Made longer or shorter it stays in its own column; moved, it may land in any.
  const held = moving?.edge ? visible.find((p) => eventKey(p) === moving.key) : undefined;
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
      <ul className="today-cal__events" aria-label={current ? "Today's events" : "Calendar events"}>
        {visible.map((p) => (
          <li
            key={eventKey(p)}
            className={`today-cal__event today-tint-${p.tint}${p.height * k < 30 ? " today-cal__event--short" : ""}${
              moving?.key === eventKey(p) ? ` today-cal__event--${moving.edge ? "stretching" : "moving"}` : ""
            }${p.work ? " today-cal__event--work" : ""}`}
            style={{
              top: p.top * k,
              height: p.height * k - 2,
              ...across(p),
            }}
          >
            <button
              type="button"
              className="today-cal__event-btn"
              data-cal-event=""
              aria-label={addRef ? [p.title, p.time, guestsLabel(p.guests)].filter(Boolean).join(" · ") : undefined}
              aria-haspopup="dialog"
              aria-expanded={open?.key === eventKey(p)}
              title={[p.title, p.time, guestsLabel(p.guests)].filter(Boolean).join(" · ")}
              onClick={(e) => toggleCard(p, e.currentTarget)}
              {...bind(sourceOf(p))}
            >
              <span className="today-cal__event-title">
                {addRef && !p.guests && p.cols === 1 && p.height * k >= 48 && (
                  <EventIcon event={p} />
                )}
                {guestsLabel(p.guests) && (
                  <UsersIcon className="today-cal__guests" size={12} role="img" aria-label={guestsLabel(p.guests)} />
                )}
                {p.title}
              </span>
              {p.height * k >= (addRef ? 48 : 40) && <span className="today-cal__event-time">{p.time}</span>}
            </button>
            {grip(p, "start")}
            {grip(p, "end")}
          </li>
        ))}
      </ul>
      {suggestion && (
        <div
          className={`today-cal__upnext today-cal__upnext--drag${suggestion.tight ? " today-cal__upnext--tight" : ""}${
            moving?.key === SUGGESTION ? " today-cal__upnext--moving" : ""
          }`}
          style={{
            top: suggestion.top * k,
            [suggestion.lane || suggestion.tight ? "height" : "minHeight"]: suggestion.height * k - 2,
            ...(suggestion.lane && across(suggestion.lane)),
          }}
          title={`Suggested slot for Up next: ${timeLabel(suggestion.start)} · ${suggestion.title}. Drag it to a time to put it in your calendar.`}
          {...bind({
            key: SUGGESTION,
            title: suggestion.title,
            tint: null,
            from: { start: suggestion.start, end: suggestion.start + suggestedMinutes(suggestion.minutes) * 60_000 },
          })}
        >
          <span className="today-cal__upnext-tag">Suggested</span> {suggestion.title}
        </div>
      )}
      {moving && (
        <div
          ref={moving.edge ? undefined : ghostRef}
          className={`today-cal__ghost today-cal__ghost--${moving.phase}${moving.tint === null ? " today-cal__ghost--new" : ` today-tint-${moving.tint}`}${
            ghostHeight < 38 ? " today-cal__ghost--row" : ""
          }`}
          style={{ top: previewTop, height: ghostHeight, ...(held && across(held)) }}
          aria-busy={moving.phase === "saving" || undefined}
        >
          {moving.edge && (
            <div ref={ghostRef} aria-hidden="true" className="today-cal__held-edge"
              style={moving.edge === "start" ? { top: 0 } : { bottom: 0 }} />
          )}
          <span className="today-cal__ghost-title">{moving.title}</span>
          <span className="today-cal__ghost-time">{timeRange(moving.to.start, moving.to.end)}</span>
        </div>
      )}
      {moving?.phase === "confirm" && (
        <div
          ref={confirmRef}
          className="today-cal__note"
          role="group" aria-label="Confirm the new time"
        >
          <span>{moving.edge ? "Change" : "Move"} to {timeRange(moving.to.start, moving.to.end)}? Guests will get an email with the new time.</span>
          <div className="today-cal__note-row">
            <button type="button" className="btn btn--primary btn--sm" onClick={() => void move(moving)}>
              {moving.edge ? "Change" : "Move"}
            </button>
            <button type="button" className="btn btn--ghost btn--sm" ref={keepRef} onClick={() => setMoving(null)}>
              Keep it
            </button>
          </div>
        </div>
      )}
      {undo && !moving && createPortal(<UndoToast message={undo.message} actionLabel="Undo" onAction={undo.run} />, document.body)}
      {block && (
        <div
          className={`today-cal__draft${draft?.saving ? " today-cal__draft--saving" : ""}${draft ? "" : " today-cal__draft--sweep"}`}
          style={{ top: blockTop, height: blockHeight }}
          aria-busy={draft?.saving || undefined}
        >
          {draft && !draft.saving && (
            <input
              ref={draftRef}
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
      {note?.kind === "error" && createPortal(
        <div className={`undo-toast today-cal__note--error${undo ? " undo-toast--lifted" : ""}`} role="alert">
          {note.text}
        </div>, document.body,
      )}
      {note?.kind === "reconnect" && (
        <div className="today-cal__note today-cal__note--reconnect" style={{ top: note.top }} role="status">
          <span>{note.text}</span>
          <button type="button" className="btn btn--primary today-cal__note-btn" onClick={onReconnect}>
            Reconnect Google
          </button>
          {connectNote && <span className="today-cal__note-sub">{connectNote}</span>}
        </div>
      )}
      {open && (
        <EventCard
          key={open.key}
          event={open.event}
          editing={open.editing}
          latest={latest}
          onSave={(changes, notifyGuests) => saveEvent(open.event, changes, notifyGuests)}
          onRefresh={refresh}
          anchor={open.anchor}
          accountCanEdit={openGranted}
          onClose={closeCard}
          onDelete={() => removeEvent(open.event)}
          onReconnect={onReconnect}
          connectNote={connectNote}
        />
      )}
    </>
  );
}

function EventIcon({ event }: { event: Placed }) {
  const Icon = event.work ? HeadphonesIcon
    : /\b(breakfast|coffee|break)\b/i.test(event.title) ? CoffeeIcon
    : /\b(lunch|dinner|meal)\b/i.test(event.title) ? UtensilsIcon
    : /\b(walk|run|gym|workout)\b/i.test(event.title) ? FootprintsIcon
    : /\b(call|meeting|review)\b/i.test(event.title) ? UsersIcon : CalendarDaysIcon;
  return <Icon size={15} />;
}

/** The column a block takes among the ones it overlaps with. */
export const across = (p: Pick<Placed, "col" | "cols">) => ({
  left: `calc(${(p.col / p.cols) * 100}% + 4px)`,
  width: `calc(${100 / p.cols}% - 8px)`,
});

function timeRangeLabel(r: MinuteRange, now: number): string {
  const day = dayStartMs(now);
  return timeRange(minutesToMs(day, r.start), minutesToMs(day, r.end));
}
