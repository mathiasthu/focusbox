// Reads and writes what the new look remembers (dotDay.ts), and starts a fresh day at midnight.
import { useCallback, useEffect, useRef, useState } from "react";
import { readDay, settle, type DotDay } from "../lib/dotDay";

const KEY = "focusbox-dot-day";

function load(day: string): DotDay {
  try {
    // A clock never runs on through a restart.
    return settle(readDay(JSON.parse(localStorage.getItem(KEY) ?? "null"), day, Date.now()));
  } catch {
    return readDay(null, day, Date.now());
  }
}

export function useDotDay(day: string): [DotDay, (change: (d: DotDay) => DotDay) => void] {
  const ref = useRef<DotDay | null>(null);
  if (ref.current === null) ref.current = load(day);
  const [, redraw] = useState(0);
  const put = useCallback((next: DotDay) => {
    if (next === ref.current) return;
    ref.current = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* full or private mode: it lasts until the app closes */
    }
    redraw((n) => n + 1);
  }, []);
  const update = useCallback((change: (d: DotDay) => DotDay) => put(change(ref.current!)), [put]);
  useEffect(() => {
    if (ref.current!.day !== day) put(readDay(ref.current, day, Date.now()));
  }, [day, put]);
  return [ref.current, update];
}
