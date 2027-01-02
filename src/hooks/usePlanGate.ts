// Whether the paid parts are open in this window. The plan decides: open at once when it is there,
// closed at a calm moment when it is gone (planGate.ts). Never written back to anyone's own switches,
// so everything is as it was when the plan returns.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { planOpen, type PlanState } from "../lib/plan";
import { closeWhenCalm } from "../lib/planGate";
import { keepBridgeOpen } from "../lib/todayBridge";

interface Rules {
  /** Nothing is under way that closing would spoil. */
  calm: () => boolean;
  /** Send what is still waiting. */
  flush?: () => Promise<unknown>;
}

const later = (fn: () => void, ms: number) => {
  const t = window.setTimeout(fn, ms);
  return () => window.clearTimeout(t);
};

export function usePlanGate(plan: PlanState, rules: Rules): boolean {
  const wanted = planOpen(plan);
  const [held, setHeld] = useState(wanted);
  const open = wanted || held;
  // Asked every second while it waits, so it has to be the newest.
  const latest = useRef(rules);
  latest.current = rules;
  // Before anything that reads through the bridge starts, and until the screen is closed too.
  useLayoutEffect(() => {
    keepBridgeOpen(open);
    return () => keepBridgeOpen(false);
  }, [open]);
  useEffect(() => {
    if (wanted) return setHeld(true);
    if (!held) return;
    return closeWhenCalm({
      later,
      calm: () => latest.current.calm(),
      flush: async () => latest.current.flush?.(),
      closed: () => setHeld(false),
    });
  }, [wanted, held]);
  return open;
}
