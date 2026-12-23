import { useEffect, useRef, useState } from "react";
import { lengthWord, minuteWord, readMinutes } from "../../lib/dotDial";
import { MOST } from "../../lib/dotTasks";
import { PlusIcon } from "../icons";

interface Props {
  plan: number;
  onChoose: (minutes: number) => void;
}

/** Minutes and the size of their dot. */
const SIZES: [number, number][] = [
  [5, 18],
  [10, 22],
  [25, 29],
  [45, 36],
];
const LONGER = [60, 90, 120];

// How long the block is: four sizes to press, and "Longer" for an hour or more, or any length typed.
export default function Lengths({ plan, onChoose }: Props) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const long = !SIZES.some(([m]) => m === plan) && plan > 45;

  const close = () => {
    setOpen(false);
    setText("");
    setNote("");
  };
  /** False = the words are not a length, and it says so. */
  const take = (raw: string): boolean => {
    const m = readMinutes(raw);
    if (m < 1 || m > MOST) {
      setNote(m > MOST ? "4 hours at most" : "Type minutes, or 2h");
      return false;
    }
    onChoose(m);
    close();
    return true;
  };
  // Going anywhere else keeps what was typed: whoever types 90 and presses Start wants 90. Words that
  // are no length stay, with the reason, and that press does nothing: Start would run the old length.
  const latest = useRef({ text, take, close });
  latest.current = { text, take, close };
  useEffect(() => {
    if (!open) return;
    const settle = () => {
      const now = latest.current;
      if (now.text.trim()) return now.take(now.text);
      now.close();
      return true;
    };
    const outside = (t: EventTarget | null) => !!t && !box.current?.contains(t as Node);
    let swallow = false;
    const down = (e: PointerEvent) => {
      swallow = outside(e.target) && !settle();
      if (!swallow) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const click = (e: MouseEvent) => {
      if (!swallow || !outside(e.target)) return;
      swallow = false;
      e.preventDefault();
      e.stopPropagation();
      box.current?.querySelector("input")?.focus();
    };
    const left = (e: FocusEvent) => {
      if (outside(e.relatedTarget)) settle();
    };
    const n = box.current;
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click, true);
    n?.addEventListener("focusout", left);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
      n?.removeEventListener("focusout", left);
    };
  }, [open]);

  if (!open) {
    return (
      <div className="dt-sizes" role="group" aria-label="How long" ref={box}>
        {SIZES.map(([m, d]) => (
          <button key={m} type="button" aria-pressed={plan === m} aria-label={minuteWord(m)} onClick={() => onChoose(m)}>
            <i style={{ width: d, height: d }} />
            {m === 5 ? "Just 5" : m}
          </button>
        ))}
        <button type="button" className="dt-sizes__more" aria-pressed={long} aria-expanded={false} aria-label={long ? `${minuteWord(plan)}. Change` : "Longer"} onClick={() => setOpen(true)}>
          <i style={{ width: 36, height: 36 }}>{long ? null : <PlusIcon size={16} />}</i>
          {long ? lengthWord(plan) : "Longer"}
        </button>
      </div>
    );
  }
  return (
    <div className="dt-sizes dt-sizes--open" role="group" aria-label="How long" ref={box}>
      {LONGER.map((m) => (
        <button
          key={m}
          type="button"
          className="dt-sizes__pill"
          aria-pressed={plan === m}
          aria-label={minuteWord(m)}
          onClick={() => {
            onChoose(m);
            close();
          }}
        >
          {lengthWord(m)}
        </button>
      ))}
      <form
        className="dt-sizes__own"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) take(text);
          else close();
        }}
      >
        <input
          autoFocus
          value={text}
          maxLength={8}
          autoComplete="off"
          aria-label="Another length, in minutes"
          placeholder="Other"
          onChange={(e) => {
            setText(e.target.value);
            setNote("");
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            close();
          }}
        />
        <span aria-hidden="true">min</span>
        {note && <small role="status">{note}</small>}
      </form>
      <button type="button" className="dt-sizes__pill dt-sizes__back" onClick={close}>
        Shorter
      </button>
    </div>
  );
}
