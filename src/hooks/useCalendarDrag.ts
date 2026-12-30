import { useEffect, useRef, useState } from "react";
import { MIN_DRAG_PX, movedSpan, resizedSpan, type ResizeEdge, type TimeSpan } from "../lib/calendarEdit";

/** One block being dragged up or down the day grid, or made longer or shorter by either edge. */
export interface Moving {
  /** The event's key, or SUGGESTION. */
  key: string;
  title: string;
  /** The event's tint; null for the suggested block. */
  tint: number | null;
  /** Dragging the body moves both endpoints. */
  edge?: ResizeEdge;
  etag?: string;
  /** Where it was. */
  from: TimeSpan;
  /** Where it is now (or will be, while asking and saving). */
  to: TimeSpan;
  phase: "drag" | "confirm" | "saving";
}

/** The suggested block's key: not a possible event key (those hold a calendar id). */
export const SUGGESTION = "suggestion";

type Source = Pick<Moving, "key" | "title" | "tint" | "edge" | "etag" | "from">;

interface Options {
  k: number;
  /** Pointer height in the grid, in pixels (follows a scroll during the drag). */
  yOf: (e: React.PointerEvent) => number;
  /** A block passed the click threshold. False refuses the drag (the caller says why). */
  onStart: (key: string) => boolean;
  onDrop: (m: Moving) => void;
}

/**
 * Dragging a block on the day grid. A press that barely moves stays a click (it opens the
 * event's card); past MIN_DRAG_PX it is a drag, and the click that follows is swallowed
 * (`wasDrag`). Escape puts the block back.
 */
export function useCalendarDrag({ k, yOf, onStart, onDrop }: Options) {
  const [moving, setMoving] = useState<Moving | null>(null);
  const press = useRef<{ id: number; y0: number; source: Source; started: boolean } | null>(null);
  const dragged = useRef(false);

  const dragging = moving?.phase === "drag";
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      press.current = null;
      setMoving(null);
    };
    // The block can leave the page mid-drag (a refresh dropped it), and then its own
    // handlers never hear the release: a press still open by now ends without a change.
    const onEnd = (e: Event) => {
      if (!press.current || ("pointerId" in e && e.pointerId !== press.current.id)) return;
      press.current = null;
      setMoving((m) => (m?.phase === "drag" ? null : m));
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerup", onEnd);
    document.addEventListener("pointercancel", onEnd);
    window.addEventListener("blur", onEnd);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerup", onEnd);
      document.removeEventListener("pointercancel", onEnd);
      window.removeEventListener("blur", onEnd);
    };
  }, [dragging]);

  function preview(e: React.PointerEvent, p: NonNullable<typeof press.current>): Moving {
    const { edge, from } = p.source;
    const dy = yOf(e) - p.y0;
    const to = edge ? resizedSpan(from, dy, k, edge) : movedSpan(from, dy, k);
    return { ...p.source, to, phase: "drag" };
  }

  function cancel(e: React.PointerEvent) {
    if (press.current?.id !== e.pointerId) return;
    press.current = null;
    setMoving((m) => (m?.phase === "drag" ? null : m));
  }

  /** Pointer handlers for one block. `source` is null for a block that isn't there to drag. */
  const bind = (source: Source | null) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (!e.isPrimary || e.button !== 0 || e.ctrlKey || moving || press.current) return;
      dragged.current = false;
      if (!source) return;
      press.current = { id: e.pointerId, y0: yOf(e), source, started: false };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!p || p.id !== e.pointerId) return;
      if (!p.started) {
        if (Math.abs(yOf(e) - p.y0) < MIN_DRAG_PX) return;
        dragged.current = true;
        if (!onStart(p.source.key)) {
          press.current = null;
          return;
        }
        p.started = true;
      }
      setMoving(preview(e, p));
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      const p = press.current;
      if (!e.isPrimary) return;
      // Only the click belonging to this drag is swallowed.
      setTimeout(() => (dragged.current = false), 0);
      if (!p || p.id !== e.pointerId) return;
      press.current = null;
      if (p.started) onDrop(preview(e, p));
    },
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
  });

  return {
    moving,
    setMoving,
    bind,
    /** True once for the click that ends a drag, so it doesn't also open the card. */
    wasDrag: () => {
      const d = dragged.current;
      dragged.current = false;
      return d;
    },
  };
}
