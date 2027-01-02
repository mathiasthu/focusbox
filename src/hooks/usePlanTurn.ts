// Notices that the plan began or is gone (rules in planTurn.ts). Says so once: `begins` runs when it
// starts, and `notice` is the line to show after it is gone, until it is put away.
import { useEffect, useRef, useState } from "react";
import type { PlanState } from "../lib/plan";
import { loadTurn, noticeFor, saveTurn, turnClosed, turnOpen, whyClosed, type PlanTurn, type WhyClosed } from "../lib/planTurn";

interface Args {
  plan: PlanState;
  /** The paid parts are open in this window (usePlanGate). */
  open: boolean;
  signedOut: boolean;
  begins: () => void;
}

export function usePlanTurn({ plan, open, signedOut, begins }: Args): { notice: WhyClosed | null; putAway: () => void } {
  const [turn, setTurn] = useState(loadTurn);
  const now = useRef(turn);
  const put = (next: PlanTurn | null) => {
    if (!next || next === now.current) return;
    now.current = next;
    saveTurn(next);
    setTurn(next);
  };
  const before = useRef<PlanState | null>(null);
  const tell = useRef(begins);
  tell.current = begins;
  useEffect(() => {
    const was = before.current;
    before.current = plan;
    if (plan !== "yes") return;
    const { next, welcome } = turnOpen(now.current, was);
    put(next);
    if (welcome) tell.current();
  }, [plan]);
  useEffect(() => {
    if (!open) put(turnClosed(now.current, whyClosed(plan, signedOut)));
  }, [open, plan, signedOut]);
  return {
    notice: open ? null : noticeFor(turn),
    putAway: () => now.current && put({ ...now.current, away: true }),
  };
}
