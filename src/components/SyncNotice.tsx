// "Sync has stopped", in the main window of both looks and on the phone. The sign-in runs out
// when a device wasn't used for 30 days, or ends when the password was reset elsewhere, and the
// only other place that says so is Settings > Account & sync. Can be put away until tomorrow.
import { useState } from "react";
import { localDay } from "../lib/focusGuard";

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

interface Props {
  /** The sign-in ran out: nothing syncs until the user logs in again. */
  expired: boolean;
  onLogIn: () => void;
}

export default function SyncNotice({ expired, onLogIn }: Props) {
  const [awayOn, setAwayOn] = useState(putAwayOn);
  const today = localDay(Date.now());
  if (!expired || awayOn === today) return null;
  return (
    <div className="start-prompt" role="status">
      <span className="perm-warning__text">
        <strong>Sync has stopped.</strong>
        <span className="perm-warning__advice">Log in again to keep your devices in step.</span>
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
