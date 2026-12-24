import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { shortTime, span, type Agenda, type AgendaRow } from "../../lib/dotAgenda";
import type { Did } from "../../lib/dotDay";
import { minuteWord } from "../../lib/dotDial";
import type { DayStyle } from "../../lib/todaySettings";
import { CalendarIcon, XIcon } from "../icons";

interface Props {
  look: DayStyle;
  agenda: Agenda | null;
  now: number;
  did: Did[];
  /** A finished task still on its way here: its place is kept, but empty. */
  hold: string | null;
  /** Shown when there is no calendar yet, or it couldn't be loaded. */
  connect: ReactNode;
  /** Under the day. */
  habits: ReactNode;
  /** Opens the page with the whole day. */
  onWhole?: () => void;
  /** Set while the day is a drawer over a narrow window. */
  onClose?: () => void;
}

const SHOW_DID = 4;
/** From here on a box has room for two lines of words and the length under them. */
const LONG = 45 * 60_000;
/** In the simple list time between two appointments is space, up to a point; a taller window gives more. */
const space = (ms: number) => `clamp(7px, ${(1 + (Math.max(0, ms) / 60_000) * 0.035).toFixed(2)}cqh, 64px)`;

// The day at a glance: how long until the next thing, what got done, now, and what is still coming.
// A longer appointment is a taller box, and free time in between is named. Or, picked in Settings, a
// simple list along a line: only what is next and when.
export default function DayRail({ look, agenda, now, did, hold, connect, habits, onWhole, onClose }: Props) {
  const simple = look === "list";
  const shown = did.slice(-SHOW_DID);
  const earlier = did.length - shown.length;
  const list = useRef<HTMLOListElement>(null);
  const [below, setBelow] = useState(0);
  // Never hide an appointment without saying so.
  const count = useRef(() => {});
  count.current = () => {
    const n = list.current;
    if (!n) return;
    const end = n.getBoundingClientRect().bottom - 10;
    setBelow([...n.querySelectorAll(".dt-ev")].filter((e) => e.getBoundingClientRect().bottom > end).length);
  };
  useLayoutEffect(() => count.current());
  useLayoutEffect(() => {
    const n = list.current;
    if (!n) return;
    const again = () => count.current();
    const ro = new ResizeObserver(again);
    ro.observe(n);
    n.addEventListener("scroll", again, { passive: true });
    return () => {
      ro.disconnect();
      n.removeEventListener("scroll", again);
    };
  }, []);

  const box = (r: AgendaRow, time: string, small: ReactNode, extra = "") => {
    const what = (
      <>
        <span>{r.title}</span>
        <small>{small}</small>
      </>
    );
    const props = { className: "dt-ev__box", title: `${r.title}, ${shortTime(r.start)} to ${shortTime(r.end)}`, style: { "--min": Math.max(0, r.end - r.start) / 60_000 } as CSSProperties };
    return (
      <li key={r.key} className={`dt-ev${r.work ? " dt-ev--work" : ""}${r.end - r.start < LONG ? " dt-ev--short" : ""}${extra}`}>
        <time>{time}</time>
        {onWhole ? (
          <button type="button" {...props} onClick={onWhole}>
            {what}
          </button>
        ) : (
          <div {...props}>{what}</div>
        )}
      </li>
    );
  };

  let last = now;
  const row = (r: AgendaRow) => {
    const on = r.start <= now;
    const above = on ? "7px" : space(r.start - last);
    last = Math.max(last, r.end);
    const what = (
      <>
        <span>{r.title}</span>
        {(on || r.end - r.start > 60 * 60_000) && <small>until {shortTime(r.end)}</small>}
      </>
    );
    const props = { className: "dt-ev__row", title: `${r.title}, ${shortTime(r.start)} to ${shortTime(r.end)}` };
    return (
      <li key={r.key} className={`dt-ev${on ? " dt-ev--on" : ""}`} style={{ marginTop: above }}>
        <time>{on ? "" : shortTime(r.start)}</time>
        {onWhole ? (
          <button type="button" {...props} onClick={onWhole}>
            {what}
          </button>
        ) : (
          <div {...props}>{what}</div>
        )}
      </li>
    );
  };

  return (
    <div className={`dt-rail${simple ? " dt-rail--list" : ""}`}>
      <header className="dt-rail__head">
        <h2>
          {(simple ? agenda?.head : agenda?.big) ?? "Today"}
          {!simple && agenda?.small && <small>{agenda.small}</small>}
        </h2>
        {onWhole && (
          <button type="button" className="iconbtn dt-rail__whole" aria-label="Open your whole day" title="Open your whole day" onClick={onWhole}>
            <CalendarIcon size={17} />
          </button>
        )}
        {onClose && (
          <button type="button" className="iconbtn dt-rail__whole" aria-label="Close your day" title="Close" data-close onClick={onClose}>
            <XIcon size={16} />
          </button>
        )}
      </header>
      {!simple && agenda?.inside && (
        <p className="dt-inside">
          <i /> {agenda.inside.title} until {shortTime(agenda.inside.end)}
        </p>
      )}
      <ol className="dt-line" ref={list}>
        {earlier > 0 && <li className="dt-did dt-did--more">{earlier} earlier</li>}
        {shown.map((d) => (
          <li
            key={d.key}
            className={`dt-did${d.half ? " dt-did--half" : ""}${hold === d.key ? " dt-did--hold" : ""}`}
            title={d.half ? `${d.title}: ${minuteWord(d.minutes)} so far` : d.title}
          >
            <i data-did={d.key} />
            <span>{simple && d.half ? `${d.title}, ${d.minutes} min` : d.title}</span>
            {!simple && d.minutes > 0 && <small>{span(d.minutes * 60_000)}</small>}
          </li>
        ))}
        <li className="dt-now" aria-label={`Now, ${shortTime(now)}`}>
          <time>{shortTime(now)}</time>
          <i />
        </li>
        {simple && agenda?.rows.map(row)}
        {!simple && agenda?.running.map((r) => box(r, "now", `until ${shortTime(r.end)}`, " dt-ev--now"))}
        {!simple && agenda?.items.map((x) =>
          x.kind === "gap" ? (
            <li key={x.key} className="dt-gap" style={{ "--min": x.ms / 60_000 } as CSSProperties}>
              <span>{span(x.ms)} free</span>
            </li>
          ) : (
            box(
              x.row,
              shortTime(x.row.start),
              <>
                {(!x.clash || x.row.end - x.row.start >= LONG) && span(x.row.end - x.row.start)}
                {x.clash && <em>overlaps</em>}
              </>,
            )
          ),
        )}
      </ol>
      {below > 0 &&
        (onWhole ? (
          <button type="button" className="dt-below" onClick={onWhole}>
            {below} later today
          </button>
        ) : (
          <p className="dt-below">{below} later today</p>
        ))}
      {connect}
      {habits}
    </div>
  );
}
