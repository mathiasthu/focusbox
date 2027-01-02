// What to say when the plan begins or is gone, and what was said already. Pure rules; App shows it.
//
// Kept on this device, because a plan can also run out while the app is closed. Nothing of the account
// is in it.
import type { PlanState } from "./plan";

/** over: it ended. out: nobody is signed in any more. expired: the server hasn't been reached for
 *  too long. */
export type WhyClosed = "over" | "out" | "expired";

export interface PlanTurn {
  /** Why the paid parts closed here; null while they are open. */
  closed: WhyClosed | null;
  /** The line about it was put away. */
  away: boolean;
}

const KEY = "focusbox-plan-turn";

export function readTurn(raw: string | null): PlanTurn | null {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<PlanTurn> | null;
    if (!v || typeof v.away !== "boolean") return null;
    if (v.closed !== null && !["over", "out", "expired"].includes(v.closed as string)) return null;
    return { closed: v.closed as WhyClosed | null, away: v.away };
  } catch {
    return null;
  }
}

export function loadTurn(): PlanTurn | null {
  try {
    return readTurn(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

export function saveTurn(m: PlanTurn): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    /* private mode or full: the line comes back at the next start */
  }
}

/** The plan is there. `before`: what it was until now (null = the app just started). Only a plan
 *  that begins is a welcome: after an update, a log-in or a day without a connection it is not. */
export function turnOpen(m: PlanTurn | null, before: PlanState | null): { next: PlanTurn; welcome: boolean } {
  const next: PlanTurn = m && m.closed === null && !m.away ? m : { closed: null, away: false };
  return { next, welcome: before === "no" && (m === null || m.closed === "over") };
}

export function whyClosed(plan: PlanState, signedOut: boolean): WhyClosed {
  return plan === "expired" ? "expired" : signedOut ? "out" : "over";
}

/** The paid parts are closed. Null = this device never had them, so there is nothing to tell. */
export function turnClosed(m: PlanTurn | null, why: WhyClosed): PlanTurn | null {
  if (!m || m.closed === why) return m;
  // Logged out after it had ended: still ended, or buying it again would look like a log-in.
  if (m.closed === "over" && why === "out") return m;
  // Logged in without a plan: this may be someone else, whose plan never ended.
  if (m.closed === "out" && why === "over") return { closed: why, away: true };
  return { closed: why, away: m.closed !== null && why !== "over" ? m.away : false };
}

export function noticeFor(m: PlanTurn | null): WhyClosed | null {
  return m && !m.away ? m.closed : null;
}
