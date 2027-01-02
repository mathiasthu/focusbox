import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { dayKey } from "../lib/todoistTasks";
import { monthGrid, parseClock } from "../lib/taskSchedule";
import { timeOptions } from "./Dropdown";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "./icons";

function Chevron({ direction }: { direction: "left" | "right" | "down" }) {
  const Glyph = { left: ChevronLeftIcon, right: ChevronRightIcon, down: ChevronDownIcon }[direction];
  return <Glyph size={14} />;
}

interface PickerProps {
  id: string;
  label: string;
  value: string;
  disabled?: boolean;
  /** An icon instead of the value and caret: the picker as a small icon button. */
  trigger?: ReactNode;
  /** The trigger's class when it is not the small icon button (a heading that opens the picker). */
  triggerClass?: string;
  title?: string;
  /** Opens under the trigger from its left edge, like a menu. Otherwise it goes beside it when there is room. */
  drop?: boolean;
  children: (close: () => void) => ReactNode;
}

export function SchedulePicker({ id, label, value, disabled, trigger, triggerClass, title, drop = false, children }: PickerProps) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  function close() {
    setOpen(false);
    anchor.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const button = anchor.current!;
    const menu = panel.current!;
    const position = () => {
      const rect = button.getBoundingClientRect();
      const { offsetHeight: h, offsetWidth: w } = menu;
      const beside = !drop && rect.left >= w + 20;
      const below = rect.bottom + 6;
      const above = rect.top - h - 6;
      const top = beside ? rect.top + (rect.height - h) / 2 : below + h <= innerHeight - 8 ? below : above;
      const left = beside ? rect.left - w - 10 : drop ? rect.left : rect.right - w;
      const bounds = button.closest("dialog")?.getBoundingClientRect();
      const fit = bounds && bounds.height >= h + 24;
      const min = fit ? bounds.top + 12 : 8;
      const max = fit ? bounds.bottom - h - 12 : innerHeight - h - 8;
      menu.style.top = Math.max(min, Math.min(max, top)) + "px";
      menu.style.left = Math.max(8, Math.min(innerWidth - w - 8, left)) + "px";
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(menu);
    const away = (e: Event) => {
      if (!menu.contains(e.target as Node) && !button.contains(e.target as Node)) setOpen(false);
    };
    const scroll = (e: Event) => {
      if (!menu.contains(e.target as Node)) position();
    };
    window.addEventListener("resize", position);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [open, drop]);

  return <div className="schedule-picker" onKeyDown={e => {
    if (open && e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); }
    if (open && e.key === "Enter") e.stopPropagation();
  }}>
    <button type="button" id={id} ref={anchor} disabled={disabled} aria-label={label + ": " + value}
      className={triggerClass ?? (trigger ? "iconbtn" : "dropdown__btn")} title={title} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id + "-choices" : undefined}
      onClick={() => setOpen(!open)}>{trigger ?? <>{value}<Chevron direction="down" /></>}</button>
    {open && <div ref={panel} id={id + "-choices"} role="dialog" aria-label={"Choose " + label.toLowerCase()} className="schedule-menu">
      {children(close)}
    </div>}
  </div>;
}

const asDate = (key: string) => new Date(key + "T12:00:00");
export function displayDay(key: string) {
  return asDate(key).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

interface Choices {
  value: string;
  choose: (value: string) => void;
}

/** `shortcuts`: what is under the days instead of Today, Tomorrow and Clear. */
export function Calendar({ value, choose, shortcuts }: Choices & { shortcuts?: { label: string; on: boolean; pick: () => void }[] }) {
  const today = dayKey(new Date());
  const [cursor, setCursor] = useState(value || today);
  const current = asDate(cursor);
  const focused = useRef<HTMLButtonElement>(null);
  const tomorrow = asDate(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  useLayoutEffect(() => {
    focused.current?.focus({ preventScroll: true });
  }, [cursor]);
  function move(days: number, months = 0) {
    const date = asDate(cursor);
    if (months) {
      date.setMonth(date.getMonth() + months, 1);
      const end = new Date(date);
      end.setMonth(end.getMonth() + 1, 0);
      date.setDate(Math.min(current.getDate(), end.getDate()));
    } else date.setDate(date.getDate() + days);
    if (date.getFullYear() >= 1000 && date.getFullYear() < 10000) setCursor(dayKey(date));
  }
  function navigate(e: KeyboardEvent) {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key === "PageDown" || e.key === "PageUp") move(0, e.key === "PageDown" ? 1 : -1);
    else if (e.key in offsets) move(offsets[e.key]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return <>
    <div className="schedule-month">
      <strong aria-live="polite">{current.toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</strong>
      <button type="button" aria-label="Previous month" onClick={() => move(0, -1)}><Chevron direction="left" /></button>
      <button type="button" aria-label="Next month" onClick={() => move(0, 1)}><Chevron direction="right" /></button>
    </div>
    <div className="schedule-days" onKeyDown={navigate}>
      {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map(name => <span key={name}>{name}</span>)}
      {monthGrid(cursor).map(key => <button type="button" key={key} aria-label={displayDay(key)} aria-pressed={key === value}
        ref={key === cursor ? focused : null} tabIndex={key === cursor ? 0 : -1}
        aria-current={key === today ? "date" : undefined} disabled={key.length !== 10}
        className={key.slice(0, 7) === cursor.slice(0, 7) ? "" : "outside"} onClick={() => choose(key)}>
        {Number(key.slice(-2))}
      </button>)}
    </div>
    <div className="schedule-shortcuts">
      {shortcuts ? shortcuts.map(s => <button type="button" key={s.label} aria-pressed={s.on} onClick={s.pick}>{s.label}</button>) : <>
        <button type="button" onClick={() => choose(today)}>Today</button>
        <button type="button" onClick={() => choose(dayKey(tomorrow))}>Tomorrow</button>
        <button type="button" disabled={!value} onClick={() => choose("")}>Clear</button>
      </>}
    </div>
  </>;
}

export function Clock({ value, choose, edit }: Choices & { edit: (time: string) => void }) {
  const [original] = useState(value);
  const [draft, setDraft] = useState(() => {
    const valid = parseClock(value);
    return valid ? timeOptions(valid).find(o => o.value === valid)?.label ?? value : value;
  });
  const parsed = parseClock(draft);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const options = timeOptions(parsed ?? "");
  useLayoutEffect(() => {
    const active = list.current?.querySelector<HTMLElement>('[tabindex="0"]');
    if (active && list.current) list.current.scrollTop = active.offsetTop - list.current.clientHeight / 2 + active.offsetHeight / 2;
  }, [parsed]);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  return <div onKeyDown={e => { if (e.key === "Escape") edit(original); }}>
    <div className="schedule-clock">
      <input ref={input} aria-label="Exact time" placeholder="9:30 AM" maxLength={10} autoComplete="off"
        value={draft} onChange={e => {
          const text = e.target.value;
          setDraft(text);
          edit(parseClock(text) ?? text.trim());
        }}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); if (parsed) choose(parsed); }
          if (e.key === "ArrowDown") { e.preventDefault(); list.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus(); }
        }} />
      <button disabled={!parsed} onClick={() => parsed && choose(parsed)}>Set</button>
    </div>
    {draft && !parsed && <p role="status">Use 9:30 AM or 14:30</p>}
    <div className="schedule-times" ref={list} onKeyDown={e => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const item = e.target as HTMLElement;
      const next = e.key === "ArrowUp" ? item.previousElementSibling : item.nextElementSibling;
      if (next instanceof HTMLElement) next.focus();
    }}>
      {options.map(o => <button key={o.value} aria-pressed={o.value === value}
        tabIndex={o.value === (parsed ?? "09:00") ? 0 : -1} onClick={() => choose(o.value)}>{o.label}</button>)}
    </div>
    <div className="schedule-shortcuts"><button onClick={() => choose(original)}>Cancel</button>
      <button disabled={!value} onClick={() => choose("")}>Remove time</button>
    </div>
  </div>;
}
