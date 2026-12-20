import { useEffect, useId, useRef, useState } from "react";

export interface DropdownOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
}

interface Props {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  /** Id for a <label htmlFor>. */
  id?: string;
  disabled?: boolean;
  /** Shown when no option matches the value. */
  placeholder?: string;
}

/**
 * The app's own pick-one list, in place of a native <select> (which draws the system's
 * popup, whatever the theme). A field with a chevron that opens the app's small menu.
 * Arrow keys, Home and End move; Enter picks; Escape or a click elsewhere closes.
 */
export default function Dropdown({ value, options, onChange, ariaLabel, id, disabled = false, placeholder = "" }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const on = list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>("button");
    on?.focus({ preventScroll: true });
    if (list && on) list.scrollTop = on.offsetTop - list.clientHeight / 2;
    // Inside a scrolling pane (Settings) the menu may open below its edge.
    list?.scrollIntoView({ block: "nearest" });
    const away = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  function close() {
    setOpen(false);
    btnRef.current?.focus({ preventScroll: true });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // close the list, not the dialog around it
      close();
      return;
    }
    if (e.key === "Tab") {
      setOpen(false);
      return;
    }
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>("button") ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    items[Math.min(items.length - 1, Math.max(0, next))]?.focus();
  }

  return (
    <div className="dropdown" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className="account__input dropdown__btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        // The name says the choice too: a button's label would otherwise hide it.
        aria-label={ariaLabel ? `${ariaLabel}: ${current?.label ?? placeholder}` : undefined}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="dropdown__text">{current?.label ?? placeholder}</span>
        <svg className="tasks-chip__caret" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5l3 3 3-3" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div ref={listRef} id={listId} className="habit__menu dropdown__menu" role="listbox" aria-label={ariaLabel}>
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              tabIndex={-1}
              className={`habit__menu-item tasks-chip-menu__item${o.value === value ? " tasks-chip-menu__item--on" : ""}`}
              onClick={() => {
                onChange(o.value);
                close();
              }}
            >
              {o.icon}{o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Times of day in quarter hours ("09:00" values, "9:00 AM" labels), plus `current` when it
 *  isn't on one (it may have been typed into an older version). */
export function timeOptions(current: string): DropdownOption[] {
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += 15) out.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  if (/^\d{2}:\d{2}$/.test(current) && !out.includes(current)) out.push(current);
  return out.sort().map((value) => {
    const h = Number(value.slice(0, 2));
    return { value, label: `${h % 12 === 0 ? 12 : h % 12}:${value.slice(3)} ${h < 12 ? "AM" : "PM"}` };
  });
}
