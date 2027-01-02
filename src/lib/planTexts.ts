// What the paid plan is and costs, in one place. The amounts are also in Stripe (the price ids on the
// sync server), on the website, in the README and in the terms: change them together.
export const PLAN_MONTH = "$7 a month";
export const PLAN_YEAR = "$60 a year";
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
export const PLAN_RENEWS = "It renews by itself until you cancel. You can cancel at any time in Settings, Account.";
export const PLAN_CLAUDE_KEY = "Ask Claude works with your own key, and Anthropic charges you for that separately.";
export const PLAN_GOOGLE_LIMIT = "Google hasn't checked Focusbox yet. It shows a warning when you connect, and only 100 new people can connect until it has.";

/** The trial is set on the server and is there once per account, on the yearly plan only. */
export function planStarts(trialAvailable: boolean): string {
  return trialAvailable
    ? `The yearly plan starts with ${PLAN_TRIAL_DAYS} free days and saves ${PLAN_YEAR_SAVES} compared with paying monthly. The monthly plan starts today.`
    : `The yearly plan saves ${PLAN_YEAR_SAVES} compared with paying monthly. You pay today.`;
}
