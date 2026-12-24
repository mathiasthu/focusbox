import { useState } from "react";
import type { SyncController } from "../hooks/useSync";

/**
 * Web app: what happens to the notes in this browser. Logging out alone leaves them here, and
 * the next person at the computer can read them.
 *
 * Erasing is the main button only when everything is uploaded. Without a subscription, or
 * after a failed sync, this browser can hold the only copy.
 */
export default function LogOutChoice({
  sync,
  onClose,
  onError,
}: {
  sync: SyncController;
  onClose: () => void;
  /** Called after the log-out, when this panel is gone already. */
  onError: (e: unknown) => void;
}) {
  const [erasing, setErasing] = useState(false);
  // The upload before the erase didn't get everything across.
  const [refused, setRefused] = useState(false);
  const onlyHere = refused || sync.notUploaded;

  async function erase() {
    setErasing(true);
    try {
      if (!(await sync.logoutAndErase(refused))) setRefused(true);
    } catch (e) {
      onClose();
      onError(e);
    } finally {
      setErasing(false);
    }
  }

  const keep = (
    <button
      key="keep"
      type="button"
      className={`account__btn${onlyHere ? " account__btn--primary" : ""}`}
      onClick={() => {
        onClose();
        void sync.logout();
      }}
      disabled={erasing}
    >
      Keep notes on this device
    </button>
  );
  const remove = (
    <button
      key="erase"
      type="button"
      className={`account__btn${refused ? " account__btn--danger" : onlyHere ? "" : " account__btn--primary"}`}
      onClick={() => void erase()}
      disabled={erasing}
    >
      {erasing ? "Erasing…" : refused ? "Erase anyway" : "Log out and erase"}
    </button>
  );

  return (
    <div className="account__choice">
      {refused ? (
        <span className="account__error" role="alert">
          Focusbox couldn't make sure that everything is uploaded, so nothing was erased. What isn't
          uploaded is only in this browser: erase it and it's gone for good.
        </span>
      ) : (
        <span className="setting__hint">
          {onlyHere
            ? "Your tasks, notes and habits are also saved in this browser, and some changes may not be uploaded yet."
            : "Your tasks, notes and habits are also saved in this browser. Erase them if other people use this computer."}
        </span>
      )}
      <div className="account__row">
        <button type="button" className="account__btn" onClick={onClose} disabled={erasing}>
          Cancel
        </button>
        {onlyHere ? [remove, keep] : [keep, remove]}
      </div>
    </div>
  );
}
