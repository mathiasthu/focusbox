import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { SINK_MS, sink } from "./motion";

interface Props {
  open: boolean;
  onClose: () => void;
  /** What opened it: the keyboard goes back there. */
  from: RefObject<HTMLElement | null>;
  calendar: (() => ReactNode) | null;
  /** Stays mounted while the page is closed: it also looks after the separate Tasks window. */
  tasks: ((shown: boolean) => ReactNode) | null;
  habits: ReactNode;
}

/** Things on the page that close themselves with Escape. */
const OWN_ESCAPE = "input, textarea, select, [contenteditable='true'], .cal-card, .detail, .habit__menu, .schedule-menu, dialog, [role='menu'], [role='listbox']";

// The whole day on one page, for planning: calendar, all tasks and the habits. The start screen is
// for doing, so there is one way back.
export default function DayPage({ open, onClose, from, calendar, tasks, habits }: Props) {
  const page = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  // Closed is closed at once, for the keyboard and for what lies behind. Only the picture takes a
  // moment to go; a timer ends it, because a hidden window never finishes an animation.
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  useLayoutEffect(() => {
    if (open || !shown) return;
    const run = sink(page.current);
    const end = window.setTimeout(() => setShown(false), SINK_MS);
    return () => {
      window.clearTimeout(end);
      run?.cancel();
    };
  }, [open, shown]);
  useEffect(() => {
    if (!open) return;
    back.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if ((e.target as Element | null)?.closest?.(OWN_ESCAPE) || document.querySelector(".cal-card, dialog[open], .habit__menu, .schedule-menu")) return;
      onClose();
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      const was = from.current;
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (was?.isConnected && (!at || at === document.body || page.current?.contains(at))) was.focus({ preventScroll: true });
      });
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    // Not a dialog: what lies behind is inert already, and the Q key for a new task skips dialogs.
    <div className="dt-page" role="region" aria-label="Your whole day" hidden={!shown} inert={!open} ref={page}>
      <header>
        <h2>Your whole day</h2>
        <button type="button" className="dt-btn dt-btn--go" ref={back} onClick={onClose}>
          Back to one thing
        </button>
      </header>
      {calendar && (
        <section className="dt-page__cal" aria-label="Calendar">
          {/* The calendar measures .today-col and its parent to fill the height. */}
          {shown && <div className="today-col">{calendar()}</div>}
        </section>
      )}
      {tasks && (
        <section className="dt-page__tasks" aria-label="Tasks">
          {tasks(shown)}
        </section>
      )}
      {habits && <section className="dt-page__habits habits">{habits}</section>}
    </div>
  );
}
