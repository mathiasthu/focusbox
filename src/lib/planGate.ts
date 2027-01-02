// When the plan ends, the paid parts close at a calm moment: not while the clock runs, and not over
// something half written. Opening needs nothing of this, that happens at once (usePlanGate.ts).

/** How long the plan has to be gone before anything happens. The server can say no and yes again
 *  within seconds, and that must not load everything twice or ask Claude twice. */
export const SETTLE_MS = 5_000;
/** How often to look whether it is calm by now. */
export const LOOK_MS = 1_000;
/** A Done that gets no answer from Todoist doesn't keep it open longer than this. */
export const FLUSH_MOST_MS = 10_000;

export interface GateRules {
  /** Send what is still waiting: a Done inside its undo time. */
  flush: () => Promise<unknown>;
  calm: () => boolean;
  /** Run `fn` after `ms`; returns a cancel function. */
  later: (fn: () => void, ms: number) => () => void;
  closed: () => void;
}

/** Closes once it is calm. Returns what stops it: the plan is back. */
export function closeWhenCalm({ flush, calm, later, closed }: GateRules): () => void {
  let stopped = false;
  let cancel = () => {};
  const look = () => {
    if (stopped) return;
    if (calm()) closed();
    else cancel = later(look, LOOK_MS);
  };
  cancel = later(() => {
    const sent = flush().catch((e: unknown) => console.error("Focusbox: a Done didn't reach Todoist before the plan closed.", e));
    void Promise.race([sent, new Promise<void>((done) => void (cancel = later(done, FLUSH_MOST_MS)))]).then(() => {
      cancel();
      look();
    });
  }, SETTLE_MS);
  return () => {
    stopped = true;
    cancel();
  };
}

/** What counts as half done. `data-unfinished` is set by the parts that know it themselves (a new
 *  task, a question for Claude, a key); the rest is recognised by what is on the screen. */
const HALF = [
  "[data-unfinished]",
  "dialog[open]", // an event, a task
  ".cal-card",
  ".today-cal__draft",
  ".today-cal__ghost",
  ".today-cal__note[role=group]",
  ".today-cal [aria-busy=true]",
  ".detail[data-day-guard]",
  "[data-day-compose]",
  "#dt-add[readonly]", // on its way to Todoist
  ".habits__add input:not(:placeholder-shown)", // the classic look builds that column again
  ".habit--editing",
].join(", ");

export function unfinished(page: Document): boolean {
  if (page.querySelector(HALF)) return true;
  const fields = page.querySelectorAll<HTMLInputElement>(".today-settings input:not([type=checkbox])");
  if (Array.from(fields).some((f) => f.value.trim())) return true;
  // Claude's answer may be read in peace. Left open behind another app it holds nothing up.
  return page.hasFocus() && !!page.querySelector("[data-reading]");
}
