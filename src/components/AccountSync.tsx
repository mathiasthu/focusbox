import { useState } from "react";
import type { SyncController } from "../hooks/useSync";
import RecoverForm from "./RecoverForm";
import NotesConflicts from "./NotesConflicts";
import DeleteAccount from "./DeleteAccount";
import OwnerStash from "./OwnerStash";
import LogOutChoice from "./LogOutChoice";
import CopyButton from "./CopyButton";
import NewPassword, { useNewPassword } from "./NewPassword";
import { checkPassword, MIN_PASSWORD_LENGTH } from "../lib/passwordPolicy";
import { AccountError } from "../lib/syncManager";
import { UnauthorizedError } from "../lib/api";
import { isTauri } from "../lib/store";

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

function formatDate(ms: number | null): string {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleDateString();
  } catch {
    return "";
  }
}

/** The plan the account has, with the date when it is known. */
export function planText(status: string, periodEnd: number | null): string {
  const date = formatDate(periodEnd);
  if (status === "trialing") {
    return date ? `Free trial until ${date}, then billed unless you cancel.` : "Free trial";
  }
  return date ? `Subscribed, renews ${date}` : "Subscribed";
}

/** What the two plans cost to start. Only the yearly one has a trial, and only once. */
export function offerText(trialAvailable: boolean): string {
  return trialAvailable
    ? "★ Best value, annual: 7-day free trial, then 2 months free compared to monthly. Monthly bills today, no trial."
    : "★ Best value, annual: 2 months free compared to monthly. Both bill today.";
}

/** Open a payment page in the browser. The sync manager has checked that it is Stripe's own
 * (stripeUrl.ts); this must stay exactly the address it returned. */
async function openPayment(url: string) {
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    // Web: same-tab redirect. Stripe success/cancel/return URLs point back to app.focusbox.net,
    // and useSync's window `focus` handler refreshes account + syncs on return.
    window.location.assign(url);
  }
}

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
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [rotated, setRotated] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotatePassword, setRotatePassword] = useState("");

  const pw = checkPassword(password.value, email);
  // Only the signup path is gated. Existing accounts may have a password that predates
  // the policy and must still be able to log in — and then change it.
  const canSignup = !busy && !!email.trim() && pw.acceptable;
  const loginDisabled = busy || !email.trim() || !password.value;

  async function openBilling(address: () => Promise<string>) {
    if (billingBusy) return;
    setBillingBusy(true);
    setBillingError(null);
    try {
      await openPayment(await address());
    } catch (e) {
      console.error("Focusbox: couldn't open the payment page.", e);
      setBillingError(textOf(e, "Couldn't open the payment page. Please try again."));
    } finally {
      setBillingBusy(false);
    }
  }

  // "Sync now": a never-subscribed account can't sync, so explain the paywall instead of
  // silently doing nothing (a gated syncNow() is a no-op server-side). past_due is left to
  // its own visible "update payment" block + status line so we don't stack a third message.
  function handleSyncNow() {
    if (sync.billingEnabled && !sync.syncEnabled && sync.subscriptionStatus !== "past_due") {
      setSyncMsg("Subscribe to turn on sync — your tasks and notes stay on this device until you do.");
      return;
    }
    setSyncMsg(null);
    sync.syncNow();
  }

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
    <span className="setting__hint">Logging out keeps your tasks, notes and habits on this computer.</span>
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
        <span className="setting__label">Cloud sync</span>
        <span className="setting__hint">
          {relogin
            ? "Your session expired. Log in again to keep syncing."
            : "Optional end-to-end-encrypted sync of your tasks, notes, habits, and settings across devices. The server can see your email address, when you sync and how much data there is, but never what you wrote."}
        </span>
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
        {sync.lastError && <span className="account__error">{sync.lastError}</span>}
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
        {relogin && keepsHint}
        {logOutChoice}
        <OwnerStash sync={sync} />
      </div>
    );
  }

  // Signed in.
  // Billing is on but this account may not write to sync right now.
  const gated = sync.billingEnabled && !sync.syncEnabled;
  const pastDue = sync.subscriptionStatus === "past_due";
  // Gated because they've never subscribed (or it lapsed/canceled) — not a card failure.
  const needsSubscribe = gated && !pastDue;

  const statusText =
    sync.status === "syncing"
      ? "Syncing…"
      : sync.status === "paused"
        ? needsSubscribe
          ? "Sync paused — subscribe to start syncing"
          : pastDue
            ? "Sync paused — payment failed"
            : "Sync paused"
        : sync.status === "error"
          ? sync.lastError ?? "Sync error"
          : sync.lastSyncedAt
            ? `Synced ${relativeTime(sync.lastSyncedAt)}`
            : "Synced";
  const statusBad = sync.status === "error" || sync.status === "paused";

  return (
    <div className="setting setting--col account">
      <span className="setting__label">Cloud sync</span>
      <span className="account__email">{sync.email}</span>
      <span className={`account__status${statusBad ? " account__status--error" : ""}`}>
        {statusText}
      </span>
      <NotesConflicts sync={sync} />
      <OwnerStash sync={sync} />

      {sync.billingEnabled &&
        (sync.syncEnabled ? (
          <div className="account__billing">
            <span className="setting__hint">
              {planText(sync.subscriptionStatus, sync.currentPeriodEnd)}
            </span>
            <button className="account__btn" onClick={() => void openBilling(sync.openPortal)} disabled={billingBusy}>
              Manage subscription
            </button>
          </div>
        ) : sync.subscriptionStatus === "past_due" ? (
          <div className="account__billing">
            <span className="account__error">
              Payment failed — sync is paused. Update your card to resume.
            </span>
            <button
              className="account__btn account__btn--primary"
              onClick={() => void openBilling(sync.openPortal)}
              disabled={billingBusy}
            >
              Update payment
            </button>
          </div>
        ) : (
          <div className="account__billing">
            <span className="setting__hint">
              Sync your tasks, notes, habits, and settings across devices — end-to-end encrypted.
              Cancel anytime.
            </span>
            <div className="account__row">
              <button
                className="account__btn account__btn--primary"
                onClick={() => void openBilling(() => sync.startCheckout("annual"))}
                disabled={billingBusy}
              >
                Annual · $20/yr
              </button>
              <button
                className="account__btn"
                onClick={() => void openBilling(() => sync.startCheckout("monthly"))}
                disabled={billingBusy}
              >
                Monthly · $2/mo
              </button>
            </div>
            <span className="account__best-value">
              {offerText(sync.trialAvailable)}
            </span>
          </div>
        ))}
      {billingError && (
        <span className="account__error" role="alert">
          {billingError}
        </span>
      )}

      <div className="account__row">
        <button
          className="account__btn"
          onClick={handleSyncNow}
          disabled={sync.status === "syncing"}
        >
          Sync now
        </button>
        {!leaving && (
          <button className="account__btn" onClick={logOut}>
            Log out
          </button>
        )}
      </div>
      {keepsHint}
      {logOutChoice}
      {needsSubscribe && syncMsg && <span className="account__error">{syncMsg}</span>}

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
