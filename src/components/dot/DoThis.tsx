import { useEffect, useRef, useState, type RefObject } from "react";

interface Props {
  /** The notes column. */
  host: RefObject<HTMLElement | null>;
  /** The place in the notes of an open line that can be picked, or null. */
  find: (line: Element) => number | null;
  onTake: (pos: number) => void;
}

/** Only whole lines: the points under a line belong to it. */
const LINES = ".ProseMirror > ul > li, .ProseMirror > ol > li";

// Notes stay notes. Resting the pointer on a line of a list shows this one button, and only then the
// line becomes the next task. The button in the notes toolbar does the same from the keyboard.
export default function DoThis({ host, find, onTake }: Props) {
  const [at, setAt] = useState<{ top: number; pos: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const look = useRef(find);
  look.current = find;
  useEffect(() => {
    const n = host.current;
    if (!n) return;
    const hide = () => setAt(null);
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" || button.current?.contains(e.target as Node)) return;
      if (e.buttons) return hide(); // selecting text, or moving a line
      const li = [...n.querySelectorAll(LINES)].find((x) => {
        const r = x.getBoundingClientRect();
        return e.clientY >= r.top - 3 && e.clientY <= r.bottom + 3;
      });
      const pos = li ? look.current(li) : null;
      if (!li || pos === null) return hide();
      const first = (li.querySelector("p") ?? li).getBoundingClientRect();
      const line = parseFloat(getComputedStyle(li).lineHeight) || 24;
      const top = Math.round(first.top - n.getBoundingClientRect().top + line / 2);
      setAt((was) => (was?.pos === pos && was.top === top ? was : { top, pos }));
    };
    n.addEventListener("pointermove", move);
    n.addEventListener("pointerleave", hide);
    n.addEventListener("scroll", hide, true);
    n.addEventListener("keydown", hide);
    return () => {
      n.removeEventListener("pointermove", move);
      n.removeEventListener("pointerleave", hide);
      n.removeEventListener("scroll", hide, true);
      n.removeEventListener("keydown", hide);
    };
  }, [host]);
  if (!at) return null;
  return (
    <button
      ref={button}
      type="button"
      tabIndex={-1}
      className="dt-dothis"
      style={{ top: at.top }}
      onClick={() => {
        setAt(null);
        onTake(at.pos);
      }}
    >
      Do this
    </button>
  );
}
