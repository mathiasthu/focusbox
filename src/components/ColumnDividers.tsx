import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  FOCUS_MIN,
  KEY_STEP,
  LEFT_BREAKPOINT,
  LEFT_MAX,
  LEFT_MIN,
  NOTES_MIN,
  dragTo,
  load,
  resolve,
  save,
  type Stored,
  type Widths,
} from "../lib/columnWidths";

// Draggable dividers between the desktop columns: calendar/habits | timer | notes.
// Drag to resize, double-click to reset, or focus one and use the arrow keys (Shift for
// bigger steps), so it works without a mouse. Widths are per device (columnWidths.ts).

type Which = "left" | "focus";

export function useColumnLayout(showLeft: boolean, enabled: boolean) {
  const [stored, setStored] = useState<Stored>(load);
  const [total, setTotal] = useState(() => window.innerWidth);

  useEffect(() => {
    if (!enabled) return;
    const onResize = () => setTotal(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [enabled]);

  const leftShown = showLeft && total >= LEFT_BREAKPOINT;
  const widths = resolve(stored, total, leftShown);
  const gridTemplateColumns = leftShown
    ? `${widths.left}px ${widths.focus}px minmax(0, 1fr)`
    : `${widths.focus}px minmax(0, 1fr)`;

  return { enabled, leftShown, widths, total, stored, setStored, gridTemplateColumns };
}

export type ColumnLayout = ReturnType<typeof useColumnLayout>;

export default function ColumnDividers({ layout }: { layout: ColumnLayout }) {
  const { enabled, leftShown, widths, total, stored, setStored } = layout;
  const [dragging, setDragging] = useState<Which | null>(null);
  const start = useRef<{ x: number; widths: Widths } | null>(null);

  // Store what is actually drawn (clamped), so a later, wider window doesn't jump back to
  // an out-of-range drag.
  const commit = useCallback(
    (next: Stored) => {
      const r = resolve(next, total, leftShown);
      const s: Stored = {
        left: next.left === null ? null : leftShown ? r.left : next.left,
        focus: next.focus === null ? null : r.focus,
      };
      setStored(s);
      save(s);
    },
    [total, leftShown, setStored],
  );

  const set = (which: Which, px: number): Stored =>
    which === "left" ? { ...stored, left: Math.round(px) } : { ...stored, focus: Math.round(px) };

  useEffect(() => {
    if (!dragging) return;
    document.body.classList.add("col-resizing");
    return () => document.body.classList.remove("col-resizing");
  }, [dragging]);

  if (!enabled) return null;

  const onPointerDown = (which: Which) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, widths };
    setDragging(which);
  };
  const onPointerMove = (which: Which) => (e: PointerEvent<HTMLDivElement>) => {
    if (dragging !== which || !start.current) return;
    const dx = e.clientX - start.current.x;
    const base = which === "left" ? start.current.widths.left : start.current.widths.focus;
    // Near the default width it snaps to it (stored as null, so it keeps following the window).
    const px = dragTo(which, base + dx, total, which === "left" ? base + dx : widths.left);
    setStored(which === "left" ? { ...stored, left: px } : { ...stored, focus: px });
  };
  const onPointerUp = (which: Which) => (e: PointerEvent<HTMLDivElement>) => {
    if (dragging !== which) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    start.current = null;
    setDragging(null);
    commit(stored);
  };
  const onKeyDown = (which: Which) => (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP;
    const now = which === "left" ? widths.left : widths.focus;
    if (e.key === "ArrowLeft") commit(set(which, now - step));
    else if (e.key === "ArrowRight") commit(set(which, now + step));
    else if (e.key === "Home" || e.key === "Escape") commit(which === "left" ? { ...stored, left: null } : { ...stored, focus: null });
    else return;
    e.preventDefault();
  };
  const reset = (which: Which) => () =>
    commit(which === "left" ? { ...stored, left: null } : { ...stored, focus: null });

  const divider = (which: Which, x: number, label: string, min: number, max: number) => (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={which === "left" ? widths.left : widths.focus}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      className={`col-divider${dragging === which ? " col-divider--drag" : ""}`}
      style={{ left: x }}
      onPointerDown={onPointerDown(which)}
      onPointerMove={onPointerMove(which)}
      onPointerUp={onPointerUp(which)}
      onPointerCancel={onPointerUp(which)}
      onDoubleClick={reset(which)}
      onKeyDown={onKeyDown(which)}
    />
  );

  return (
    <>
      {leftShown &&
        divider(
          "left",
          widths.left,
          "Resize the calendar and habits column",
          LEFT_MIN,
          Math.max(LEFT_MIN, Math.min(LEFT_MAX, total - FOCUS_MIN - NOTES_MIN)),
        )}
      {divider(
        "focus",
        widths.left + widths.focus,
        "Resize the timer column",
        FOCUS_MIN,
        Math.max(FOCUS_MIN, total - widths.left - NOTES_MIN),
      )}
    </>
  );
}
