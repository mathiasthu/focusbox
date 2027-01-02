// What stands in Settings, Today and Connections while the plan isn't there: what it holds, what it
// costs, and the next step. The same in both places. Someone whose plan couldn't be checked for too
// long is asked to connect or log in and never to buy: they pay already.
import { useState } from "react";
import type { SyncController } from "../hooks/useSync";
import { PLAN_OFFLINE_MS, type PlanState } from "../lib/plan";
import { buyPlan } from "../lib/payment";
import { PLAN_CLAUDE_KEY, PLAN_GOOGLE_LIMIT, PLAN_MONTH, PLAN_PARTS, PLAN_REFUND, PLAN_RENEWS, PLAN_YEAR, planStarts, WITHDRAW } from "../lib/planTexts";
import { AccountError, type Plan } from "../lib/syncManager";
import "./AccountSync.css"; // the list of what is in the plan

type Sync = Pick<SyncController, "email" | "signInExpired" | "billingEnabled" | "trialAvailable" | "startCheckout" | "cancelPaymentWait">;

interface Props {
  plan: PlanState;
  sync: Sync;
  /** Settings, Account. */
  onAccount: () => void;
}

// Fixed addresses; the capability allows exactly these.
export const TERMS_URL = "https://focusbox.net/terms";
export const PRIVACY_URL = "https://focusbox.net/privacy";
export const WITHDRAW_URL = "https://focusbox.net/withdraw";

async function openPage(url: string) {
  if ("__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

/** Beside every button that makes an account or opens the payment page. */
export function TermsLine({ by }: { by: "creating an account" | "buying the plan" }) {
  const link = (url: string, name: string) => (
    <button type="button" className="account__link account__link--inline" onClick={() => void openPage(url)}>
      {name}
    </button>
  );
  return (
    <span className="setting__hint">
      By {by} you accept the {link(TERMS_URL, "terms")} and the {link(PRIVACY_URL, "privacy policy")}.
    </span>
  );
}

/** Opens the form on the website. It works without signing in, so also after the account is gone. */
export function WithdrawButton() {
  return (
    <button type="button" className="account__btn" onClick={() => void openPage(WITHDRAW_URL)}>
      {WITHDRAW}
    </button>
  );
}

const DAYS = Math.round(PLAN_OFFLINE_MS / (24 * 60 * 60 * 1000));

/** What the button does. Buying needs an account, and the server's word that there is something to buy. */
export function nextStep(plan: PlanState, sync: Pick<Sync, "email" | "signInExpired" | "billingEnabled">): "buy" | "sign-in" | "log-in" | "account" {
  if (sync.email === null) return plan === "expired" ? "log-in" : "sign-in";
  if (sync.signInExpired) return "log-in";
  return plan === "expired" || !sync.billingEnabled ? "account" : "buy";
}

const LABEL = { "sign-in": "Create an account or log in", "log-in": "Log in", account: "Open Account" } as const;

export default function PlanOffer({ plan, sync, onAccount }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = nextStep(plan, sync);

  async function buy(which: Plan) {
    setBusy(true);
    setError(null);
    try {
      await buyPlan(sync, which);
      onAccount(); // it waits for the payment there
    } catch (e) {
      console.error("Focusbox: couldn't open the payment page.", e);
      setError(e instanceof AccountError ? e.message : "Couldn't open the payment page. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const go = step !== "buy" && (
    <div className="account__row">
      <button type="button" className="account__btn account__btn--primary" onClick={onAccount}>
        {LABEL[step]}
      </button>
    </div>
  );

  if (plan === "expired") {
    return (
      <div className="setting setting--col plan-offer">
        <span className="setting__label">The plan is closed for now</span>
        <span className="setting__hint">
          Focusbox couldn't check your plan for {DAYS} days. Connect to the internet or log in again, and it opens. You
          don't have to buy it again, and everything you connected is kept.
        </span>
        {go}
      </div>
    );
  }
  return (
    <div className="setting setting--col plan-offer">
      <span className="setting__label">This is part of the plan</span>
      <span className="setting__hint">
        The plan costs {PLAN_YEAR} or {PLAN_MONTH}. It has:
      </span>
      <ul className="plan-parts">
        {PLAN_PARTS.map((part) => (
          <li key={part}>{part}</li>
        ))}
      </ul>
      <span className="setting__hint">
        {planStarts(sync.trialAvailable)} {PLAN_RENEWS} {PLAN_REFUND}
      </span>
      <span className="setting__hint">
        {PLAN_CLAUDE_KEY} {PLAN_GOOGLE_LIMIT}
      </span>
      {go || (
        <>
          <TermsLine by="buying the plan" />
          <div className="account__row">
            <button type="button" className="account__btn account__btn--primary" disabled={busy} onClick={() => void buy("annual")}>
              Yearly plan, {PLAN_YEAR}
            </button>
            <button type="button" className="account__btn" disabled={busy} onClick={() => void buy("monthly")}>
              Monthly plan, {PLAN_MONTH}
            </button>
          </div>
        </>
      )}
      {error && (
        <span className="account__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
