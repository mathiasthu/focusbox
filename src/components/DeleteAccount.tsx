import { useState } from "react";
import type { SyncController } from "../hooks/useSync";
import { AccountError } from "../lib/syncManager";
import { isTauri } from "../lib/store";
import { planView, type PlanView } from "../lib/accountPlan";

/** What goes with the account at the server. The plan ends at once, also in a period that is paid
 * for; the terms say when that is refunded. */
export function whatGoes(view: PlanView, trial: boolean): string {
  switch (view) {
    case "subscribed":
    case "past_due":
      return `This permanently deletes your synced data and ends your plan at once. ${
        trial ? "You won't be billed for it." : "The rest of the period isn't refunded, unless you can still withdraw from the contract. You do that at focusbox.net/withdraw, before or after you delete the account."
      }`;
    case "included":
      return "This permanently deletes your synced data, and the plan that is included with this account ends.";
    case "asking":
      return "This permanently deletes your synced data and ends your plan at once, if you have one.";
    default:
      return "This permanently deletes your account and your synced data.";
  }
}

export default function DeleteAccount({
  sync,
  onError,
}: {
  sync: SyncController;
  /** For a message that arrives after the account is gone, and this panel with it. */
  onError: (message: string) => void;
}) {
  const [arming, setArming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [eraseLocal, setEraseLocal] = useState(false);
  const armed = !!sync.email && typed.trim().toLowerCase() === sync.email.toLowerCase();

  async function doDelete() {
    if (!armed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await sync.deleteAccount(eraseLocal); // manager returns to signed-out on success
    } catch (e) {
      if (e instanceof AccountError && e.code === "erase_incomplete") onError(`Your account is deleted. ${e.message}`);
      else setError("Couldn't delete the account. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!arming) {
    return (
      <button className="account__btn account__btn--danger" onClick={() => setArming(true)}>
        Delete account
      </button>
    );
  }
  return (
    <div className="account__danger">
      <span className="setting__hint">
        {whatGoes(planView(sync), sync.subscriptionStatus === "trialing")}{" "}
        {eraseLocal
          ? "What is on this device is erased too, and nothing can bring it back."
          : `Your tasks, notes and habits stay on this device. If you later create another account here, they're set aside for you to restore, under "Data from other accounts on this device".`}{" "}
        Type your email to confirm.
      </span>
      <input
        className="account__input"
        type="email"
        autoComplete="off"
        placeholder={sync.email ?? "Email"}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        disabled={busy}
      />
      <label className="account__checkbox">
        <input
          type="checkbox"
          checked={eraseLocal}
          onChange={(e) => setEraseLocal(e.target.checked)}
          disabled={busy}
        />
        <span>
          {isTauri
            ? "Also erase what Focusbox saved on this computer: tasks, notes, habits, focus stats, parked tasks that weren't sent yet, and your Todoist, Claude, Google and iCloud sign-ins"
            : "Also erase my tasks, notes and habits in this browser"}
          {sync.stashedOwners.length > 0 && ". This includes the data from other accounts on this device"}
        </span>
      </label>
      {error && <span className="account__error">{error}</span>}
      <div className="account__row">
        <button
          className="account__btn"
          onClick={() => {
            setArming(false);
            setTyped("");
            setError(null);
          }}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          className="account__btn account__btn--danger"
          onClick={() => void doDelete()}
          disabled={!armed || busy}
        >
          {busy ? "Deleting…" : "Delete account"}
        </button>
      </div>
    </div>
  );
}
