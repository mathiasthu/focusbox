// What the account screens say about the plan, from the server's answer in this run. Whether the paid
// parts are open is another question, with another answer: usePlan() in plan.ts.
import type { SyncSnapshot } from "./syncManager";

/**
 * asking      no answer yet in this run: starting, or no connection
 * off         this server sells nothing
 * none        no plan, so it can be bought
 * subscribed  paid for, or in the free days
 * past_due    the card failed and Stripe tries again
 * included    the plan without paying for it
 */
export type PlanView = "asking" | "off" | "none" | "subscribed" | "past_due" | "included";

export function planView(s: Pick<SyncSnapshot, "hasPlan" | "billingEnabled" | "subscriptionStatus">): PlanView {
  if (s.hasPlan === null) return "asking";
  if (!s.billingEnabled) return "off";
  if (s.subscriptionStatus === "past_due") return "past_due";
  if (!s.hasPlan) return "none";
  // A free account can have an old, ended subscription. There is nothing to manage then.
  return s.subscriptionStatus === "active" || s.subscriptionStatus === "trialing" ? "subscribed" : "included";
}

/** There was a plan, and Stripe has given up on it or it was cancelled. */
export const planEnded = (status: string): boolean => ["canceled", "unpaid", "paused"].includes(status);

export function formatDate(ms: number | null): string {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleDateString();
  } catch {
    return "";
  }
}

/** The plan the account pays for, with the date when it is known. The server doesn't say whether it
 * was cancelled for the end of the period, so this doesn't promise that it goes on. */
export function planText(status: string, periodEnd: number | null): string {
  const date = formatDate(periodEnd);
  if (status === "trialing") {
    return date ? `Free trial until ${date}, then billed unless you cancel.` : "Free trial";
  }
  return date ? `You have the plan. It renews on ${date}, unless you have cancelled it.` : "You have the plan.";
}

/** In the browser the plan is less than in the app. Said before someone buys it there. */
export const PLAN_IN_BROWSER =
  "The calendars, Todoist, suggestions and Ask Claude work in the Mac and Windows app. Here in the browser, the plan adds sync.";
