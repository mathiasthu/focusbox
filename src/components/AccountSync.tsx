import { useState } from "react";
import type { SyncController } from "../hooks/useSync";
import RecoverForm from "./RecoverForm";
import NotesConflicts from "./NotesConflicts";
import DeleteAccount from "./DeleteAccount";
import OwnerStash from "./OwnerStash";
import LogOutChoice from "./LogOutChoice";
import CopyButton from "./CopyButton";
import NewPassword, { useNewPassword } from "./NewPassword";
import { TermsLine, WithdrawButton } from "./PlanOffer";
import { checkPassword, MIN_PASSWORD_LENGTH } from "../lib/passwordPolicy";
import { AccountError, type Plan } from "../lib/syncManager";
import { UnauthorizedError } from "../lib/api";
import { isTauri } from "../lib/store";
import { SUPPORT_EMAIL } from "../lib/config";
import { planOpen, usePlan, type PlanState } from "../lib/plan";
import { PLAN_IN_BROWSER, planEnded, planText, planView } from "../lib/accountPlan";
import { buyPlan, openPayment } from "../lib/payment";
import {
  PLAN_CLAUDE_KEY,
  PLAN_FREE,
  PLAN_GOOGLE_LIMIT,
  PLAN_MONTH,
  PLAN_PARTS,
  PLAN_REFUND,
  PLAN_RENEWS,
  PLAN_TRIAL_DAYS,
  PLAN_YEAR,
  planStarts,
} from "../lib/planTexts";
import "./AccountSync.css";

function relativeTime(ts: number | null): string {
  if (!ts) return "";
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (secs < 5) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

/** What the plan holds, and in the browser version how much of it works there. */
function PlanParts() {
  return (
    <>
      <ul className="plan-parts">
        {PLAN_PARTS.map((part) => (
          <li key={part}>{part}</li>
        ))}
      </ul>
      {!isTauri && <span className="setting__hint">{PLAN_IN_BROWSER}</span>}
    </>
  );
}

/** Above the log-in form when the sign-in ran out. Never an offer to buy: most people who read this
 * have the plan already. */
function expiredText(plan: PlanState): string {
  if (plan === "no") return "Your session expired. Log in again to use your account.";
  if (plan === "expired") {
    return "Your session expired, and the plan closed because Focusbox couldn't check it for 30 days. Log in again and it opens. You don't have to buy it again.";
  }
  return "Your session expired. Log in again to keep the plan open and your devices in step.";
}

/** While there is no answer yet about the account. */
function askingText(plan: PlanState): string {
  return plan === "expired"
    ? "The plan is closed because Focusbox couldn't check it for 30 days. Connect to the internet and check again. You don't have to buy it again."
    : "Focusbox is asking the server about your plan. Until it answers, everything stays as it is.";
}

/** What a wrong log-in says (messageFor in syncManager.ts). A new person can get it too: Enter logs in. */
const WRONG_LOGIN = "Incorrect email or password.";

/** Messages made for the user are shown as they are; anything else gets the general one. */
const textOf = (e: unknown, otherwise: string) => (e instanceof AccountError ? e.message : otherwise);

interface Props {
  sync: SyncController;
}

export default function AccountSync({ sync }: Props) {
  // Not from `status`: with an expired sign-in that changes at every try, and one wrong
  // password would show the signed-in screen of an account that no longer syncs.
  const signedIn = sync.email !== null && !sync.signInExpired;
  const [email, setEmail] = useState(sync.email ?? "");
  const password = useNewPassword();
  const [busy, setBusy] = useState(false);
  const [billingBusy, setBillingBusy] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // A message about something that ended the sign-in: the part of the screen it came from is
  // gone by the time it arrives.
  const [afterwards, setAfterwards] = useState<string | null>(null);
  const plan = usePlan();
  const [checking, setChecking] = useState(false);
  // "Check again" had an answer, and it was no.
  const [notYet, setNotYet] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotated, setRotated] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotatePassword, setRotatePassword] = useState("");

  const pw = checkPassword(password.value, email);
  // Only the signup path is gated. Existing accounts may have a password that predates
  // the policy and must still be able to log in — and then change it.
  const canSignup = !busy && !!email.trim() && pw.acceptable;
  const loginDisabled = busy || !email.trim() || !password.value;

  async function openBilling(open: () => Promise<void>) {
    if (billingBusy) return;
    setBillingBusy(true);
    setBillingError(null);
    setNotYet(false);
    try {
      await open();
    } catch (e) {
      console.error("Focusbox: couldn't open the payment page.", e);
      setBillingError(textOf(e, "Couldn't open the payment page. Please try again."));
    } finally {
      setBillingBusy(false);
    }
  }

  const openPortal = () => openBilling(async () => openPayment(await sync.openPortal()));
  const buy = (which: Plan) => openBilling(() => buyPlan(sync, which));

  async function checkAgain() {
    if (checking) return;
    setChecking(true);
    setNotYet(false);
    try {
      await sync.checkPayment();
      setNotYet(true); // with a yes, the part of the screen that says this is gone
    } finally {
      setChecking(false);
    }
  }
  const checkButton = (
    <button className="account__btn" onClick={() => void checkAgain()} disabled={checking}>
      {checking ? "Checking…" : "Check again"}
    </button>
  );

  async function run(action: (e: string, p: string) => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setAfterwards(null);
    setRotated(false);
    try {
      await action(email.trim(), password.value);
      password.clear();
    } catch {
      // error is surfaced via sync.lastError
    } finally {
      setBusy(false);
    }
  }

  async function rotateRecovery() {
    if (rotating || !rotatePassword) return;
    setRotating(true);
    setRotateError(null);
    try {
      await sync.activateRecoveryKey(rotatePassword);
      setRotatePassword("");
      setRotated(true);
    } catch (e) {
      // Without an answer the panel itself says what to do (newRecoveryKeyUnsure), and with an
      // expired sign-in the log-in form takes its place.
      if (e instanceof UnauthorizedError || (e instanceof AccountError && e.code === "no_answer")) return;
      setRotateError(textOf(e, "Couldn't replace the recovery key. Please try again."));
    } finally {
      setRotating(false);
    }
  }

  function logOut() {
    if (isTauri) void sync.logout();
    else setLeaving(true);
  }
  const keepsHint = isTauri && (
    <span className="setting__hint">
      Logging out keeps your tasks, notes and habits on this computer.
      {planOpen(plan) &&
        " The calendars, Todoist, suggestions and Ask Claude close until you log in again. What you connected is kept."}
    </span>
  );
  const logOutChoice = leaving && sync.email !== null && (
    <LogOutChoice
      sync={sync}
      onClose={() => setLeaving(false)}
      onError={(e) => setAfterwards(`You're logged out. ${textOf(e, "Some of your data on this device couldn't be erased.")}`)}
    />
  );

  // One-time recovery-key panel (after signup, or after replacing the key) — must be
  // acknowledged before continuing.
  if (sync.recoveryKey) {
    return (
      <div className="setting setting--col account">
        <span className="setting__label">
          {sync.recoveryKeyIsRotation ? "Save your new recovery key" : "Save your recovery key"}
        </span>
        <span className="setting__hint">
          {sync.recoveryKeyIsRotation
            ? "This replaces your old recovery key, which no longer works. It's the only way to recover your encrypted data if you forget your password — store it somewhere safe."
            : "This is the only way to recover your encrypted data if you forget your password. We can't reset it for you — store it somewhere safe."}
        </span>
        <code className="account__recovery">{sync.recoveryKey}</code>
        <span className="setting__hint">
          Anyone who has this key can read your data and take over the account, so treat it
          like the password itself. Other apps on this computer can read what you copy, so
          Focusbox tries to take the key off the clipboard after 90 seconds.
        </span>
        <div className="account__row">
          <CopyButton text={sync.recoveryKey} />
          <button
            className="account__btn account__btn--primary"
            onClick={() => sync.dismissRecoveryKey()}
          >
            I've saved it
          </button>
        </div>
      </div>
    );
  }

  if (!signedIn) {
    if (recovering) {
      return <RecoverForm sync={sync} onBack={() => setRecovering(false)} />;
    }
    const relogin = sync.email !== null;
    // With a suggested password in the field there is no account to log in to yet.
    const creating = password.isSuggested;
    return (
      <div className="setting setting--col account">
        {relogin ? (
          <span className="setting__hint">{expiredText(plan)}</span>
        ) : (
          <>
            <span className="setting__hint">{PLAN_FREE} You only need an account for the plan.</span>
            <span className="setting__hint">
              The plan costs {PLAN_MONTH}, or {PLAN_YEAR} after {PLAN_TRIAL_DAYS} free days. It renews until you
              cancel. It has:
            </span>
            <PlanParts />
          </>
        )}
        {afterwards && (
          <span className="account__error" role="alert">
            {afterwards}
          </span>
        )}
        <input
          className="account__input"
          type="email"
          autoComplete="username"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
        />
        <NewPassword
          password={password}
          email={email}
          placeholder="Password"
          hint={`New here? Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`}
          autoComplete="current-password"
          disabled={busy}
          onEnter={() => {
            if (creating ? canSignup : !loginDisabled) void run(creating ? sync.signup : sync.login);
          }}
          choosing={!relogin}
        />
        {sync.lastError && (
          <span className="account__error">
            {sync.lastError}
            {!relogin && sync.lastError === WRONG_LOGIN && " New here? Press Create account below."}
          </span>
        )}
        {!relogin && <TermsLine by="creating an account" />}
        <div className="account__row">
          {!relogin && (
            <button
              className={`account__btn${creating && canSignup ? " account__btn--primary" : ""}`}
              onClick={() => void run(sync.signup)}
              disabled={!canSignup}
              title={pw.acceptable ? undefined : "Choose a stronger password to create an account"}
            >
              Create account
            </button>
          )}
          <button
            // Disabled looks like the disabled "Create account" (plain grey .account__btn
            // at half opacity), not the accent pill at half opacity.
            className={`account__btn${loginDisabled || creating ? "" : " account__btn--primary"}`}
            onClick={() => void run(sync.login)}
            disabled={loginDisabled}
          >
            {busy ? "…" : "Log in"}
          </button>
        </div>
        <div className="account__row">
          <button className="account__link" onClick={() => setRecovering(true)}>
            Forgot password?
          </button>
          {relogin && !leaving && (
            <button className="account__link" onClick={logOut}>
              Log out
            </button>
          )}
        </div>
        {!relogin && (
          // Below the buttons, which would be out of view in a small window otherwise.
          <span className="setting__hint">
            With the plan, your tasks, notes, habits and settings are then synced too, end-to-end encrypted. The server
            can see your email address, when you sync and how much data there is, but never what you wrote.
          </span>
        )}
        {relogin && keepsHint}
        {logOutChoice}
        <OwnerStash sync={sync} />
      </div>
    );
  }

  // Signed in.
  const view = planView(sync);
  // Billing is on but this account may not write to sync right now.
  const gated = sync.billingEnabled && !sync.syncEnabled;

  const statusText =
    view === "none"
      ? "Not synced. Sync is part of the plan."
      : sync.status === "syncing"
        ? "Syncing…"
        : sync.status === "paused"
          ? view === "past_due"
            ? "Sync is paused until your payment goes through"
            : "Sync is paused"
          : sync.status === "error"
            ? sync.lastError ?? "Sync error"
            : sync.lastSyncedAt
              ? `Synced ${relativeTime(sync.lastSyncedAt)}`
              : "Synced";
  const statusBad = view !== "none" && (sync.status === "error" || sync.status === "paused");

  return (
    <div className="setting setting--col account">
      <span className="account__email">{sync.email}</span>
      <span className={`account__status${statusBad ? " account__status--error" : ""}`}>
        {statusText}
      </span>
      <NotesConflicts sync={sync} />
      <OwnerStash sync={sync} />

      {view === "asking" && (
        <div className="account__billing">
          <span className="setting__hint">{askingText(plan)}</span>
          <div className="account__row">{checkButton}</div>
        </div>
      )}
      {view === "subscribed" && (
        <div className="account__billing">
          <span className="setting__hint">{planText(sync.subscriptionStatus, sync.currentPeriodEnd)}</span>
          {!isTauri && <span className="setting__hint">{PLAN_IN_BROWSER}</span>}
          <div className="account__row">
            <button className="account__btn" onClick={() => void openPortal()} disabled={billingBusy}>
              Manage subscription
            </button>
            <WithdrawButton />
          </div>
          <span className="setting__hint">{PLAN_REFUND}</span>
        </div>
      )}
      {view === "included" && (
        <div className="account__billing">
          <span className="setting__hint">The plan is included with this account.</span>
          {!isTauri && <span className="setting__hint">{PLAN_IN_BROWSER}</span>}
        </div>
      )}
      {view === "past_due" && (
        <div className="account__billing">
          <span className="account__error">
            The payment for your plan failed.{" "}
            {isTauri && "The rest of the plan stays open while Stripe tries your card again. "}
            Update your card to keep the plan.
          </span>
          <div className="account__row">
            <button
              className="account__btn account__btn--primary"
              onClick={() => void openPortal()}
              disabled={billingBusy}
            >
              Update payment
            </button>
            <WithdrawButton />
          </div>
        </div>
      )}
      {view === "none" && sync.paymentWait === "waiting" && (
        <div className="account__billing">
          <span className="setting__label">Waiting for your payment</span>
          <span className="setting__hint" role="status">
            {notYet
              ? "It isn't there yet. Focusbox keeps looking."
              : isTauri
                ? "Pay on the page that opened in your browser. After that the plan opens here by itself, usually within a few seconds."
                : "Your payment is on its way from Stripe. The plan opens here by itself, usually within a few seconds."}
          </span>
          <div className="account__row">
            {checkButton}
            <button
              className="account__btn"
              onClick={() => {
                setNotYet(false);
                sync.cancelPaymentWait();
              }}
            >
              Cancel waiting
            </button>
          </div>
        </div>
      )}
      {view === "none" && sync.paymentWait !== "waiting" && (
        <div className="account__billing">
          {sync.paymentWait === "over" && (
            <>
              <span className="account__error" role="status">
                {notYet ? "Still nothing." : "Focusbox hasn't seen your payment."} If you did pay, don't pay again:
                check once more, or write to {SUPPORT_EMAIL}.
              </span>
              <div className="account__row">{checkButton}</div>
            </>
          )}
          <span className="setting__hint">
            {planEnded(sync.subscriptionStatus) &&
              `Your plan has ended. Your tasks, notes and habits are still here${isTauri ? ", and what you connected is kept" : ""}. `}
            The plan has:
          </span>
          <PlanParts />
          <span className="account__best-value">{planStarts(sync.trialAvailable)}</span>
          <span className="setting__hint">
            {PLAN_RENEWS} {PLAN_REFUND} {PLAN_CLAUDE_KEY} {PLAN_GOOGLE_LIMIT}
          </span>
          <TermsLine by="buying the plan" />
          <div className="account__row">
            <button
              className="account__btn account__btn--primary"
              onClick={() => void buy("annual")}
              disabled={billingBusy}
            >
              Yearly plan, {PLAN_YEAR}
            </button>
            <button className="account__btn" onClick={() => void buy("monthly")} disabled={billingBusy}>
              Monthly plan, {PLAN_MONTH}
            </button>
          </div>
          {planEnded(sync.subscriptionStatus) && (
            <div className="account__row">
              <WithdrawButton />
            </div>
          )}
        </div>
      )}
      {billingError && (
        <span className="account__error" role="alert">
          {billingError}
        </span>
      )}

      <div className="account__row">
        {!gated && (
          <button className="account__btn" onClick={() => sync.syncNow()} disabled={sync.status === "syncing"}>
            Sync now
          </button>
        )}
        {!leaving && (
          <button className="account__btn" onClick={logOut}>
            Log out
          </button>
        )}
      </div>
      {keepsHint}
      {logOutChoice}

      <div className="account__recovery-rotate">
        {sync.newRecoveryKey ? (
          <>
            <span className={sync.newRecoveryKeyUnsure ? "account__error" : "setting__hint"}>
              {sync.newRecoveryKeyUnsure
                ? "The connection dropped, so either key may be the working one now. Keep both, and try again to be sure of this one."
                : "This is your new recovery key. Save it first, then enter your password to switch to it. Until then your old key keeps working."}
            </span>
            <code className="account__recovery">{sync.newRecoveryKey}</code>
            <input
              className="account__input"
              type="password"
              autoComplete="current-password"
              placeholder="Current password"
              value={rotatePassword}
              onChange={(e) => setRotatePassword(e.target.value)}
              disabled={rotating}
              onKeyDown={(e) => {
                if (e.key === "Enter") void rotateRecovery();
              }}
            />
            <div className="account__row">
              <CopyButton text={sync.newRecoveryKey} />
              {!sync.newRecoveryKeyUnsure && (
                <button
                  className="account__btn"
                  onClick={() => {
                    sync.cancelRecoveryKey();
                    setRotatePassword("");
                    setRotateError(null);
                  }}
                  disabled={rotating}
                >
                  Cancel
                </button>
              )}
              <button
                className="account__btn account__btn--primary"
                onClick={() => void rotateRecovery()}
                disabled={rotating || !rotatePassword}
              >
                {rotating ? "…" : sync.newRecoveryKeyUnsure ? "Try again" : "Replace recovery key"}
              </button>
            </div>
          </>
        ) : (
          <button
            className="account__link"
            onClick={() => {
              setRotated(false);
              setRotateError(null);
              sync.prepareRecoveryKey();
            }}
          >
            Replace recovery key
          </button>
        )}
        {rotateError && (
          <span className="account__error" role="alert">
            {rotateError}
          </span>
        )}
        {rotated && !sync.newRecoveryKey && (
          <span className="setting__hint" role="status">
            Your new recovery key works now. The old one no longer does.
          </span>
        )}
      </div>

      <DeleteAccount sync={sync} onError={setAfterwards} />
    </div>
  );
}
