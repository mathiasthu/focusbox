// The user's own list in the notes next to Today's 3 (rules in notesPlan.ts).
// Gives the card the number of lines left in that list, and the Todoist task to ask about
// after its line was crossed off. Never writes to the notes or to Todoist itself. The memory
// is for this device and this day only; it stays out of sync on purpose.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  forgetCrossed,
  matchTask,
  ownOpenLines,
  planLines,
  readMemory,
  startDay,
  trackCrossed,
  type PlanLine,
  type PlanMemory,
} from "../lib/notesPlan";
import { dateHeadingText } from "../lib/notesThree";
import type { NotesDoc } from "../lib/store";
import type { RankedTask } from "../lib/todayRank";

const KEY = "focusbox-today-notes-plan";

function load(day: string): PlanMemory | null {
  try {
    return readMemory(JSON.parse(localStorage.getItem(KEY) ?? "null"), day);
  } catch {
    return null;
  }
}

interface Args {
  /** The Today view is on and the notes are loaded. */
  ready: boolean;
  doc: NotesDoc;
  day: string;
  /** Open tasks a line can stand for. */
  tasks: RankedTask[];
  /** The new look: the list under today's date is the user's own (see ownOpenLines). */
  dated?: boolean;
}

export function useNotesPlan({ ready, doc, day, tasks, dated = false }: Args) {
  const lines = useMemo(() => (ready ? planLines(doc, dateHeadingText(new Date())) : []), [ready, doc, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const [memory, setMemory] = useState<PlanMemory | null>(null);
  const memoryRef = useRef<PlanMemory | null>(null);
  const prev = useRef<PlanLine[] | null>(null);

  const save = (m: PlanMemory) => {
    if (m === memoryRef.current) return;
    memoryRef.current = m;
    setMemory(m);
    try {
      localStorage.setItem(KEY, JSON.stringify(m));
    } catch {
      /* full or private mode: it lasts until the app closes */
    }
  };

  useEffect(() => {
    if (!ready) {
      prev.current = null;
      return;
    }
    const known = memoryRef.current?.day === day ? memoryRef.current : load(day);
    const m = known ?? startDay(day, lines);
    save(trackCrossed(m, prev.current ?? lines, lines));
    prev.current = lines;
  }, [ready, day, lines]);

  const current = memory?.day === day ? memory : null;
  const ask = useMemo(() => {
    for (const key of current?.crossed ?? []) {
      const task = matchTask(key, tasks, (t) => [t.title, t.task.content]);
      if (task) return { key, task };
    }
    return null;
  }, [current, tasks]);

  const open = useMemo(() => (ready ? ownOpenLines(lines, current, dated) : []), [ready, lines, current, dated]);

  return {
    /** The lines still to do in the user's own list of today, in order (the new look starts there). */
    open,
    /** Every top-level list line in the notes. */
    lines,
    /** Lines left in the user's own list of today; 0 = no such list, or all done. */
    left: open.length,
    ask: ready ? ask : null,
    /** The question was answered, either way. */
    answered: (key: string) => {
      if (memoryRef.current) save(forgetCrossed(memoryRef.current, key));
    },
  };
}
