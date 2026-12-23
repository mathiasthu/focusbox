import { useEffect, useRef, type ReactNode, type RefObject } from "react";

interface Props {
  open: boolean;
  onClose: () => void;
  /** What opened it: the keyboard goes back there. */
  from: RefObject<HTMLElement | null>;
  calendar: (() => ReactNode) | null;
  /** Stays mounted while the page is closed: it also looks after the separate Tasks window. */
  tasks: ((open: boolean) => ReactNode) | null;
  habits: ReactNode;
}

/** Things on the page that close themselves with Escape. */
const OWN_ESCAPE = "input, textarea, select, [contenteditable='true'], .cal-card, .detail, .habit__menu, .schedule-menu, dialog, [role='menu'], [role='listbox']";

// The whole day on one page, for planning: calendar, all tasks and the habits. The start screen is
// for doing, so there is one way back.
export default function DayPage({ open, onClose, from, calendar, tasks, habits }: Props) {
  const back = useRef<HTMLButtonElement>(null);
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
        if (was?.isConnected && (!document.activeElement || document.activeElement === document.body)) was.focus({ preventScroll: true });
      });
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    // Not a dialog: what lies behind is inert already, and the Q key for a new task skips dialogs.
    <div className="dt-page" role="region" aria-label="Your whole day" hidden={!open}>
      <header>
        <h2>Your whole day</h2>
        <button type="button" className="dt-btn dt-btn--go" ref={back} onClick={onClose}>
          Back to one thing
        </button>
      </header>
      {calendar && (
        <section className="dt-page__cal" aria-label="Calendar">
          {/* The calendar measures .today-col and its parent to fill the height. */}
          {open && <div className="today-col">{calendar()}</div>}
        </section>
      )}
      {tasks && (
        <section className="dt-page__tasks" aria-label="Tasks">
          {tasks(open)}
        </section>
      )}
      {habits && <section className="dt-page__habits habits">{habits}</section>}
    </div>
  );
}
