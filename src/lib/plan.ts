// Whether this computer has the paid plan: the calendars, Todoist, suggestions, Ask Claude and sync.
//
// The server decides; this only remembers its last answer, so the app knows at the first paint and
// without a connection. It is a lock for fairness: the code is public, and these services talk to
// this computer directly.
//
// Never use `syncEnabled` of the sync snapshot for this. That is also true before the first answer
// and for someone who is signed out.
import { useSyncExternalStore } from "react";

/** What the account answer says that matters here. */
export interface PlanAnswer {
  syncEnabled: boolean;
  subscriptionStatus: string;
}

export interface PlanRecord {
  /** Whose answer it is: the owner tag of the signed-in account, never an email address. */
  account: string;
  active: boolean;
  /** When the server said so. */
  checkedAt: number;
}

/**
 * yes      the plan is there
 * no       it isn't, or nobody is signed in
 * unknown  nothing remembered yet: the first start of a version that asks, before the answer
 * expired  it was there, but the server hasn't been reached for too long: ask to connect or to
 *          log in, never to buy
 */
export type PlanState = "yes" | "no" | "unknown" | "expired";

/** As long as a sign-in lasts without going online. */
export const PLAN_OFFLINE_MS = 30 * 24 * 60 * 60 * 1000;
/** A clock that was set back a little is fine; an answer from next week is not. */
const AHEAD_MS = 24 * 60 * 60 * 1000;

export const K_PLAN = "focusbox-plan";

/** A card that failed doesn't close the day at once: Stripe tries it again for a while. */
export function planActive(a: PlanAnswer): boolean {
  return a.syncEnabled || a.subscriptionStatus === "past_due";
}

export function planState(r: PlanRecord | null, now: number): PlanState {
  if (!r) return "unknown";
  if (!r.active) return "no";
  return now - r.checkedAt > PLAN_OFFLINE_MS || r.checkedAt - now > AHEAD_MS ? "expired" : "yes";
}

/** The paid parts stay open until the first answer, so an update never closes them for a moment. */
export function planOpen(s: PlanState): boolean {
  return s === "yes" || s === "unknown";
}

function parse(raw: string | null): PlanRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<PlanRecord> | null;
    if (!r || typeof r.account !== "string" || typeof r.active !== "boolean" || !Number.isFinite(r.checkedAt)) return null;
    return { account: r.account, active: r.active, checkedAt: r.checkedAt as number };
  } catch {
    return null;
  }
}

export function loadPlan(): PlanRecord | null {
  try {
    return parse(localStorage.getItem(K_PLAN));
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/** Only for a real answer of the server, and for "nobody is signed in" (`NO_PLAN`). */
export function savePlan(r: PlanRecord): void {
  try {
    localStorage.setItem(K_PLAN, JSON.stringify(r));
  } catch {
    /* private mode or full: it is asked again at the next start */
  }
  tell();
}

export const noPlan = (now: number): PlanRecord => ({ account: "", active: false, checkedAt: now });

/** The preview build has no account: it has the plan, and `?plan=0` shows it without. */
function preview(): PlanState | null {
  if (import.meta.env.MODE !== "mock") return null;
  return typeof location !== "undefined" && new URLSearchParams(location.search).get("plan") === "0" ? "no" : "yes";
}

export function currentPlan(now = Date.now()): PlanState {
  return preview() ?? planState(loadPlan(), now);
}

function subscribe(l: () => void): () => void {
  // Another window of the app wrote it. A null key: the whole storage was cleared.
  const other = (e: StorageEvent) => {
    if (e.key === K_PLAN || e.key === null) l();
  };
  listeners.add(l);
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", other);
  };
}

/** The plan as it is now, in every window of the app. */
export function usePlan(): PlanState {
  return useSyncExternalStore(subscribe, () => currentPlan(), () => "unknown");
}
