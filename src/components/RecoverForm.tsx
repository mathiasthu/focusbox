import { useState } from "react";
import type { SyncController } from "../hooks/useSync";
import { checkPassword, MIN_PASSWORD_LENGTH } from "../lib/passwordPolicy";
import NewPassword, { useNewPassword } from "./NewPassword";

export default function RecoverForm({
  sync,
  onBack,
}: {
  sync: SyncController;
  onBack: () => void;
}) {
  const [email, setEmail] = useState(sync.email ?? "");
  const [recoveryKey, setRecoveryKey] = useState("");
  const password = useNewPassword();
  const [busy, setBusy] = useState(false);
  const ready = !!email.trim() && !!recoveryKey.trim() && checkPassword(password.value, email).acceptable;

  // Also for Enter, which doesn't care that the button is disabled.
  async function submit() {
    if (busy || !ready) return;
    setBusy(true);
    try {
      await sync.recover(email.trim(), recoveryKey.trim(), password.value);
      password.clear();
      onBack(); // or this form is what shows after the next log-out
      setRecoveryKey("");
    } catch {
      /* surfaced via sync.lastError */
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setting setting--col account">
      <span className="setting__label">Reset password with recovery key</span>
      <span className="setting__hint">
        Enter the recovery key you saved at signup and a new password. Without the key we can't
        reset it for you. The key you enter here is used up, and a replacement is shown once when
        the reset finishes. Your other devices have to log in again.
      </span>
      <input
        className="account__input"
        type="email"
        autoComplete="username"
        placeholder="Email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        disabled={busy}
      />
      <input
        className="account__input"
        type="text"
        autoComplete="off"
        placeholder="Recovery key"
        value={recoveryKey}
        onChange={(e) => setRecoveryKey(e.target.value)}
        disabled={busy}
      />
      <NewPassword
        password={password}
        email={email}
        placeholder="New password"
        hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        autoComplete="new-password"
        disabled={busy}
        onEnter={() => void submit()}
      />
      {sync.lastError && <span className="account__error">{sync.lastError}</span>}
      <div className="account__row">
        <button className="account__btn" onClick={onBack} disabled={busy}>
          Back to log in
        </button>
        <button
          className="account__btn account__btn--primary"
          onClick={() => void submit()}
          disabled={busy || !ready}
        >
          {busy ? "…" : "Reset password"}
        </button>
      </div>
    </div>
  );
}
