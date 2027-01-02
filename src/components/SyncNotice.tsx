// "Sync has stopped", in the main window of both looks and on the phone. The sign-in runs out
// when a device wasn't used for 30 days, or ends when the password was reset elsewhere, and the
// only other place that says so is Settings, Account. The plan hangs on it too: it stays open for
// 30 days after the last answer and closes then. Can be put away until tomorrow.
import { useState } from "react";
import { localDay } from "../lib/focusGuard";
import { loadPlan, PLAN_OFFLINE_MS, usePlan, type PlanState } from "../lib/plan";
import { formatDate } from "../lib/accountPlan";
import { isTauri } from "../lib/store";

/** The day the notice was put away. Device-local, never in the synced settings. */
const AWAY_KEY = "focusbox-sync-notice-away";

export function putAwayOn(): string | null {
  try {
    return localStorage.getItem(AWAY_KEY);
  } catch {
    return null;
  }
}

export function putAway(day: string): void {
  try {
    localStorage.setItem(AWAY_KEY, day);
  } catch {
    /* private mode or full: it comes back at the next start */
  }
}

/** Never an offer to buy: whoever reads this may well pay already. In the browser version the plan
 * is sync and nothing else, so there is no more to say about it there. */
function notice(plan: PlanState): { what: string; advice: string } {
  if (plan === "expired" && isTauri) {
    return { what: "You're logged out, so the plan has closed.", advice: "Log in again and it opens. You don't have to buy it again." };
  }
  const until = plan === "yes" && isTauri ? formatDate((loadPlan()?.checkedAt ?? NaN) + PLAN_OFFLINE_MS) : "";
  return {
    what: "Sync has stopped.",
    advice: until
      ? `Log in again to keep your devices in step. The plan stays open until ${until}.`
      : "Log in again to keep your devices in step.",
  };
}

interface Props {
  /** The sign-in ran out: nothing syncs until the user logs in again. */
  expired: boolean;
  onLogIn: () => void;
}

export default function SyncNotice({ expired, onLogIn }: Props) {
  const [awayOn, setAwayOn] = useState(putAwayOn);
  const plan = usePlan();
  const today = localDay(Date.now());
  // Without the plan nothing hangs on the sign-in: there was no sync that stopped.
  if (!expired || plan === "no" || awayOn === today) return null;
  const { what, advice } = notice(plan);
  return (
    <div className="start-prompt" role="status">
      <span className="perm-warning__text">
        <strong>{what}</strong>
        <span className="perm-warning__advice">{advice}</span>
      </span>
      <span className="start-prompt__actions">
        <button type="button" className="btn btn--primary start-prompt__btn" onClick={onLogIn}>
          Log in
        </button>
        <button
          type="button"
          className="btn start-prompt__btn"
          onClick={() => {
            putAway(today);
            setAwayOn(today);
          }}
        >
          Not today
        </button>
      </span>
    </div>
  );
}
