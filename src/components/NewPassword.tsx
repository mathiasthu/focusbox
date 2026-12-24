import { useState } from "react";
import { checkPassword, suggestPassword } from "../lib/passwordPolicy";
import CopyButton from "./CopyButton";

/** A password field that can be filled with a suggested one. */
export function useNewPassword() {
  const [value, setValue] = useState("");
  const [suggested, setSuggested] = useState("");
  return {
    value,
    /** the field holds exactly what was suggested */
    isSuggested: suggested !== "" && value === suggested,
    /** readable from the suggestion until the field is emptied, also while it is changed */
    readable: suggested !== "",
    type(next: string) {
      setValue(next);
      if (!next) setSuggested("");
    },
    suggest() {
      const pw = suggestPassword();
      setValue(pw);
      setSuggested(pw);
    },
    clear() {
      setValue("");
      setSuggested("");
    },
  };
}

interface Props {
  password: ReturnType<typeof useNewPassword>;
  email: string;
  placeholder: string;
  /** what to say while the field is empty */
  hint: string;
  autoComplete: "current-password" | "new-password";
  disabled: boolean;
  onEnter: () => void;
  /** False where only an existing password makes sense: no rules and no suggestion then. */
  choosing?: boolean;
}

/** The password field for signing up and for a reset: what is wrong with the password, and
 * "Suggest one", which shows a random one to save. */
export default function NewPassword({ password, email, placeholder, hint, autoComplete, disabled, onEnter, choosing = true }: Props) {
  const verdict = checkPassword(password.value, email);
  const refused = password.value !== "" && !verdict.acceptable;
  return (
    <>
      <input
        className="account__input"
        type={password.readable ? "text" : "password"}
        autoComplete={autoComplete}
        spellCheck={false}
        placeholder={placeholder}
        value={password.value}
        onChange={(e) => password.type(e.target.value)}
        disabled={disabled}
        onKeyDown={(e) => {
          if (e.key === "Enter") onEnter();
        }}
      />
      {!choosing ? null : password.isSuggested ? (
        <div className="account__row account__row--text">
          <CopyButton text={password.value} disabled={disabled} />
          <span className="setting__hint">
            Save this password somewhere safe before you go on. Focusbox tries to take it off the clipboard after 90
            seconds.
          </span>
        </div>
      ) : (
        (!password.value || verdict.message) && (
          <span className={refused ? "account__error" : "setting__hint"}>
            {password.value ? verdict.message : hint}{" "}
            <button type="button" className="account__link account__link--inline" onClick={password.suggest} disabled={disabled}>
              Suggest one
            </button>
          </span>
        )
      )}
    </>
  );
}
