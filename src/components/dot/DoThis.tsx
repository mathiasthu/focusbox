import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeftIcon, XIcon } from "../icons";

export interface FoundLine {
  pos: number;
  /** Its id when it was picked before. */
  id: string | null;
}

interface Props {
  /** The notes column. */
  host: RefObject<HTMLElement | null>;
  /** The line this element stands for, or the one with the cursor (null); null when it can't be picked. */
  find: (line: Element | null) => FoundLine | null;
  /** The picked line that is on top of the start screen now. */
  top: string | null;
  onTake: (pos: number) => void;
  onLeave: (id: string) => void;
}

/** Only whole lines: the points under a line belong to it. */
const LINES = ".ProseMirror > ul > li, .ProseMirror > ol > li";

// Notes stay notes. Resting the pointer on a line of a list shows this one button in the margin, in
// front of the line and on the side of the start screen; its words slide out over the edge, so they
// never cover the note. Only a press makes the line the next task; on the line that is on top it takes
// it off again. From the keyboard:
// Cmd+Enter (Ctrl+Enter) on the line, or the button in the notes toolbar.
export default function DoThis({ host, find, top, onTake, onLeave }: Props) {
  const [at, setAt] = useState<{ y: number; line: Element; id: string | null } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const now = useRef({ find, top, onTake, onLeave });
  now.current = { find, top, onTake, onLeave };
  const press = useRef((line: Element | null) => {
    // Looked up again at the press: the notes may have changed since.
    const f = line && !line.isConnected ? null : now.current.find(line);
    setAt(null);
    if (!f) return false;
    if (f.id && f.id === now.current.top) now.current.onLeave(f.id);
    else now.current.onTake(f.pos);
    return true;
  });
  useEffect(() => {
    const n = host.current;
    if (!n) return;
    const hide = () => setAt(null);
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" || button.current?.contains(e.target as Node)) return;
      if (e.buttons) return hide(); // selecting text, or moving a line
      const line = [...n.querySelectorAll(LINES)].find((x) => {
        const r = x.getBoundingClientRect();
        return e.clientY >= r.top - 3 && e.clientY <= r.bottom + 3;
      });
      const f = line ? now.current.find(line) : null;
      if (!line || !f) return hide();
      const first = (line.querySelector("p") ?? line).getBoundingClientRect();
      const y = Math.round(first.top - n.getBoundingClientRect().top + (parseFloat(getComputedStyle(line).lineHeight) || 24) / 2);
      setAt((was) => (was?.line === line && was.y === y && was.id === f.id ? was : { y, line, id: f.id }));
    };
    const key = (e: KeyboardEvent) => {
      hide();
      if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || !(e.target as Element).closest?.(".ProseMirror")) return;
      if (!press.current(null)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    n.addEventListener("pointermove", move);
    n.addEventListener("pointerleave", hide);
    n.addEventListener("scroll", hide, true);
    n.addEventListener("keydown", key, true);
    return () => {
      n.removeEventListener("pointermove", move);
      n.removeEventListener("pointerleave", hide);
      n.removeEventListener("scroll", hide, true);
      n.removeEventListener("keydown", key, true);
    };
  }, [host]);
  if (!at) return null;
  const off = !!at.id && at.id === top;
  return (
    <button
      ref={button}
      type="button"
      tabIndex={-1}
      className={`dt-dothis${off ? " dt-dothis--off" : ""}`}
      style={{ top: at.y }}
      title={off ? "Take it off the start screen. It stays in your notes." : `Make this your next task (${/Mac/.test(navigator.platform) ? "⌘" : "Ctrl+"}Enter)`}
      onClick={() => press.current(at.line)}
    >
      {off ? <XIcon size={14} /> : <ArrowLeftIcon size={14} />}
      <span>{off ? "Not now" : "Do this"}</span>
    </button>
  );
}
