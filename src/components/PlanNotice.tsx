// One line in the main window of both looks when the paid parts have just closed. Without it the
// calendar and the tasks are simply gone, which looks like lost data. Put away once, it stays away.
import { PLAN_OFFLINE_MS } from "../lib/plan";
import type { WhyClosed } from "../lib/planTurn";

interface Props {
  why: WhyClosed;
  /** There are tasks in Todoist to speak of. */
  todoist: boolean;
  onPlan: () => void;
  onAccount: () => void;
  onPutAway: () => void;
}

const DAYS = Math.round(PLAN_OFFLINE_MS / (24 * 60 * 60 * 1000));

export default function PlanNotice({ why, todoist, onPlan, onAccount, onPutAway }: Props) {
  const kept = todoist ? "Your connections are kept, and your tasks are still in Todoist." : "Your connections are kept.";
  const say = {
    over: { title: "Your plan has ended.", text: kept, button: "See the plan", go: onPlan },
    out: { title: "You're logged out, so the plan is closed here.", text: kept, button: "Log in", go: onAccount },
    expired: {
      title: `Focusbox couldn't check your plan for ${DAYS} days.`,
      text: `Connect to the internet and it opens again. You don't have to buy it again. ${kept}`,
      button: "Open Account",
      go: onAccount,
    },
  }[why];
  return (
    <div className="start-prompt" role="status">
      <span className="perm-warning__text">
        <strong>{say.title}</strong>
        <span className="perm-warning__advice">{say.text}</span>
      </span>
      <span className="start-prompt__actions">
        <button type="button" className="btn btn--primary start-prompt__btn" onClick={say.go}>
          {say.button}
        </button>
        <button type="button" className="btn start-prompt__btn" onClick={onPutAway}>
          Got it
        </button>
      </span>
    </div>
  );
}
