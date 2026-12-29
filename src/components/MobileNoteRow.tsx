import { useLayoutEffect, useRef, type CSSProperties, type PointerEvent } from "react";
import type { NoteChecklistItem } from "../lib/mobileNotes";
import { crossesNote, noteGesture, type NoteGesture } from "../lib/noteGesture";
import type { NotesDoc } from "../lib/store";
import { CheckIcon } from "./icons";

interface Props {
  doc: NotesDoc;
  item: NoteChecklistItem;
  onToggle: () => void;
}

interface Press {
  id: number;
  x: number;
  y: number;
  width: number;
  gesture: NoteGesture;
  doc: NotesDoc;
}

type RowEvent = PointerEvent<HTMLButtonElement>;

export default function MobileNoteRow({ doc, item, onToggle }: Props) {
  const press = useRef<Press | null>(null);
  const tap = useRef<NotesDoc | undefined>(undefined);
  const row = useRef<HTMLButtonElement>(null);

  function reset() {
    press.current = null;
    const button = row.current;
    if (!button) return;
    button.removeAttribute("data-swipe");
    button.style.removeProperty("--cross");
  }

  // A path can point at a different item after a merge, even when the text is identical.
  useLayoutEffect(() => {
    tap.current = undefined;
    reset();
  }, [doc]);

  function start(e: RowEvent) {
    if (e.button !== 0 || !e.isPrimary || press.current) return;
    e.currentTarget.style.removeProperty("--from");
    tap.current = doc;
    press.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, width: e.currentTarget.clientWidth, gesture: "tap", doc,
    };
    if (e.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
  }

  function move(e: RowEvent) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    p.gesture = noteGesture(p.gesture, dx, e.clientY - p.y);
    if (p.gesture === "tap") return;
    tap.current = undefined;
    if (p.gesture === "scroll") return;

    const progress = Math.min(1, Math.abs(dx) / (p.width * 0.52));
    const button = e.currentTarget;
    button.style.setProperty("--cross", (item.done ? 1 - progress : progress) * 100 + "%");
    button.style.setProperty("--from", (dx < 0) !== item.done ? "right" : "left");
    button.dataset.swipe = crossesNote(dx, p.width) ? "ready" : "moving";
  }

  function finish(e: RowEvent) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    reset();
    if (e.type !== "pointerup" || p.doc !== doc) {
      tap.current = undefined;
      return;
    }
    const dx = e.clientX - p.x;
    const gesture = noteGesture(p.gesture, dx, e.clientY - p.y);
    if (gesture !== "tap") tap.current = undefined;
    if (gesture === "swipe" && crossesNote(dx, p.width)) onToggle();
  }

  return (
    <button
      ref={row}
      type="button"
      role="checkbox"
      aria-checked={item.done}
      className="mobile-notes__row"
      style={{ "--indent": Math.min(item.depth, 3) } as CSSProperties}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onClick={(event) => {
        // A pointer click can follow a completed swipe. Keyboard and assistive clicks stand alone.
        if (event.detail === 0) event.currentTarget.style.removeProperty("--from");
        if (event.detail === 0 || tap.current === doc) onToggle();
        tap.current = undefined;
      }}
    >
      <span className="mobile-notes__tick"><CheckIcon size={16} strokeWidth={2.9} /></span>
      <span className="mobile-notes__text"><span>{item.text}</span></span>
    </button>
  );
}
