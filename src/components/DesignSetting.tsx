import { useState } from "react";
import { runningDesign, storeDesign, storedDesign, type Design } from "../lib/design";

interface Props {
  /** A timer is running or on hold: it doesn't survive a restart. */
  timerBusy: boolean;
  onRestart: () => Promise<void>;
}

const OPTIONS: { value: Design; label: string }[] = [
  { value: "classic", label: "Classic" },
  { value: "dot", label: "New" },
];

// Settings > General: the classic Focusbox or the new one. Both are in the app; the choice is
// kept on this device and takes effect when Focusbox starts again.
export default function DesignSetting({ timerBusy, onRestart }: Props) {
  const [next, setNext] = useState<Design>(storedDesign);
  const [restarting, setRestarting] = useState(false);
  const pick = (d: Design) => {
    storeDesign(d);
    setNext(d);
  };
  return (
    <div className="setting setting--col">
      <div className="setting__row">
        <span className="setting__label">Focusbox version</span>
        <div className="segmented" role="group" aria-label="Focusbox version">
          {OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              className={`segmented__opt${next === o.value ? " segmented__opt--active" : ""}`}
              aria-pressed={next === o.value}
              onClick={() => pick(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      {next === runningDesign ? (
        <span className="setting__hint">
          {runningDesign === "classic"
            ? "New has one big button and shows your next small step. Your notes, tasks and settings are the same in both."
            : "Your notes, tasks and settings are the same in both, so you can go back any time."}
        </span>
      ) : (
        <div className="design-restart" role="status">
          <span className="setting__hint">
            Restart Focusbox to open the {next === "dot" ? "new" : "classic"} version.{timerBusy ? " The timer that is running stops." : ""}
          </span>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={restarting}
            onClick={() => {
              setRestarting(true);
              void onRestart().finally(() => setRestarting(false));
            }}
          >
            {restarting ? "Restarting…" : "Restart now"}
          </button>
        </div>
      )}
    </div>
  );
}
