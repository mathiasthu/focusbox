// What the paid plan is and costs, in one place. The amounts are also in Stripe (the price ids on the
// sync server), on the website, in the README and in the terms: change them together.
const MONTH = "$7";
const YEAR = "$60";
export const PLAN_MONTH = `${MONTH} a month`;
export const PLAN_YEAR = `${YEAR} a year`;
/** 12 x $7 = $84. */
export const PLAN_YEAR_SAVES = "$24";
export const PLAN_TRIAL_DAYS = 7;

/** What it holds, for a list. */
export const PLAN_PARTS = [
  "Google and iCloud Calendar beside the timer",
  "Todoist beside the timer",
  "A suggestion for your next task, from Todoist",
  "Ask Claude, with your own Claude key",
  "Sync between your computers and the browser",
] as const;

export const PLAN_HOLDS = "The plan has Google and iCloud Calendar, Todoist, suggestions for your next task, Ask Claude and sync.";
export const PLAN_FREE = "The timer, tasks, notes and habits are free, and on a Mac so is the question \"Is this part of the task?\"";
/** Said before someone pays. */
export const PLAN_RENEWS = "It renews until you cancel. You can do that at any time in Settings, with Manage subscription.";
export const PLAN_CLAUDE_KEY = "Ask Claude works with your own key, and Anthropic charges you for that separately.";
export const PLAN_GOOGLE_LIMIT = "Google hasn't checked Focusbox yet, so it shows a warning, and only 100 new people can connect until it has. Try it right after you buy, while you can still get your money back.";
/** Mathias, January 2, 2027. The whole rule is in the terms, under Refunds. */
export const PLAN_REFUND = "If you live in the EU, you can get your money back within 14 days after your first payment. Anywhere else you have 48 hours. Fill in the form at focusbox.net/withdraw.";

/** On the button that opens the form. The EU rule asks for these words (Article 11a of Directive 2011/83/EU). */
export const WITHDRAW = "Withdraw from the contract here";

/** What someone pays and when. The server decides about the free days: only on the yearly plan, and only
 * for an account that never had a subscription, a monthly one included. */
export function planStarts(trialAvailable: boolean): string {
  return trialAvailable
    ? `The yearly plan is free for ${PLAN_TRIAL_DAYS} days, then you pay ${YEAR}. Cancel before that and you pay nothing. It saves ${PLAN_YEAR_SAVES} compared with paying monthly. The monthly plan has no free days: you pay ${MONTH} today.`
    : `The yearly plan saves ${PLAN_YEAR_SAVES} compared with paying monthly. You pay today.`;
}
