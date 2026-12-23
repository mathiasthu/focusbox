// Small moves for the task on screen, written by Claude: once per task, only with a Claude key and
// the Today view on, with the model chosen in Settings. What is sent: the task's title, its
// project and the first move that is already known. A failed call changes nothing.
import { useEffect, useRef } from "react";
import { getBridge } from "../lib/todayBridge";
import { MODEL_IDS, type TodayModel } from "../lib/todaySettings";
import { MOVES_ID, movesSystemPrompt, movesUserPrompt } from "../lib/dotMoves";
import { parseSteps, STEPS_SCHEMA } from "../lib/notesThree";
import type { DotTask } from "../lib/dotTasks";

/** The task has to stay on screen this long first: a line in the notes may still be being typed. */
const SETTLE_MS = 2500;

interface Args {
  /** Claude may be asked at all. */
  on: boolean;
  model: TodayModel;
  task: DotTask | null;
  /** The first move on screen; "" when there is none yet. */
  first: string;
  /** Not asked before, and no moves of its own. */
  wanted: boolean;
  /** The clock runs: ask again if the start screen didn't get to it. */
  running: boolean;
  onMoves: (key: string, moves: string[]) => void;
}

export function useDotMoves({ on, model, task, first, wanted, running, onMoves }: Args): void {
  const latest = useRef({ model, first, onMoves, task });
  latest.current = { model, first, onMoves, task };
  const busy = useRef(new Set<string>());
  const key = task?.key ?? "";
  const go = on && wanted && !!key;
  useEffect(() => {
    if (!go) return;
    const ask = () => {
      const { task: now, first: move, model: m } = latest.current;
      if (!now || now.key !== key || busy.current.has(key)) return;
      if (document.activeElement?.closest(".ProseMirror")) {
        t = window.setTimeout(ask, SETTLE_MS); // still writing: look again in a moment
        return;
      }
      busy.current.add(key);
      void getBridge()
        .then((b) => b.claude(MODEL_IDS[m], movesSystemPrompt(), movesUserPrompt(now.title, now.ranked?.task.project ?? "", move), STEPS_SCHEMA, 4000)) // thinking counts too
        .then((r) => latest.current.onMoves(key, parseSteps(r.text, new Set([MOVES_ID])).get(MOVES_ID) ?? []))
        .catch(() => {
          // Offline, or no answer: the task works without them. Asked again next time it is on screen.
          busy.current.delete(key);
        });
    };
    let t = window.setTimeout(ask, running ? 300 : SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [go, key, running]);
}
