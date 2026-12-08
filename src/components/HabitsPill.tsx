import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { lastSevenDays, liveHabits, todayProgress, type Habit } from "../lib/habits";
import { HabitRow } from "./HabitTracker";

interface Props {
  habits: Habit[];
  onChange: (habits: Habit[]) => void;
  today: string;
  /** Same pending-delete set the column gets: those habits are hidden and not counted. */
  pendingIds: ReadonlySet<string>;
}

/** Same breakpoint as the habits column (@media rule next to .app in styles.css). */
const WIDE = "(min-width: 1100px)";
const POPOVER_WIDTH = 280;
const EDGE = 8;

/**
 * Narrow-window stand-in for the habits column: a "Habits 2/5" pill in the focus column's
 * top bar that opens the habit list as a popover, so a habit can be ticked without widening
 * the window. CSS hides the pill from 1100px up (the column is there); the popover also
 * closes itself when the window grows past that. App renders this only when the tracker
 * is on, never on the phone view and never in the demo.
 */
export default function HabitsPill({ habits, onChange, today, pendingIds }: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({});
  const pillRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const visible = liveHabits(habits).filter((h) => !pendingIds.has(h.id));
  const { done, total } = todayProgress(visible, today);
  const week = lastSevenDays(today);

  const place = useCallback(() => {
    const r = pillRef.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - POPOVER_WIDTH - EDGE));
    setPos({ top: r.bottom + 8, left, maxHeight: Math.max(160, window.innerHeight - r.bottom - 8 - EDGE) });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!popRef.current?.contains(t) && !pillRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      pillRef.current?.focus();
    };
    const media = window.matchMedia(WIDE);
    const onMedia = () => {
      if (media.matches) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    media.addEventListener("change", onMedia);
    onMedia();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
      media.removeEventListener("change", onMedia);
    };
  }, [open, place]);

  function update(next: Habit) {
    onChange(habits.map((h) => (h.id === next.id ? next : h)));
  }

  return (
    <>
      <button
        ref={pillRef}
        type="button"
        className="habits-pill"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="habits-pill__dot" aria-hidden="true" />
        Habits{total > 0 ? ` ${done}/${total}` : ""}
      </button>
      {open && (
        <div ref={popRef} className="habits-popover" role="dialog" aria-label="Habits" style={pos}>
          <ul className="habits-popover__list">
            {visible.map((habit) => (
              <HabitRow key={habit.id} habit={habit} today={today} week={week} onUpdate={update} compact />
            ))}
            {visible.length === 0 && <li className="habits__empty">No habits yet.</li>}
          </ul>
          <p className="habits-popover__foot">Widen the window for the full view</p>
        </div>
      )}
    </>
  );
}
