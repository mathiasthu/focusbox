// What Focusbox asks Google for, right before the Google sign-in opens. Google's rules for
// calendar access want this inside the app at that moment, with a privacy link people can find.
// The wording matches the privacy page and what was sent to Google: change them together.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { isSecondHalf } from "../lib/doublePress";

export const GOOGLE_PRIVACY_URL = "https://focusbox.net/privacy#google";

// A fixed address; the capability allows exactly this one.
async function openPrivacy() {
  if ("__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(GOOGLE_PRIVACY_URL);
  } else {
    window.open(GOOGLE_PRIVACY_URL, "_blank", "noopener");
  }
}

interface Props {
  onContinue: () => void;
  onCancel: () => void;
}

/** The text and the buttons. Settings shows them in the Google Calendar row. */
export function GoogleAskText({ onContinue, onCancel }: Props) {
  const go = useRef<HTMLButtonElement>(null);
  // In Settings the buttons can be below the edge: the focus brings them into view.
  useEffect(() => go.current?.focus(), []);
  const [since] = useState(() => performance.now());
  return (
    <div
      className="google-ask"
      onClickCapture={(e) => {
        if (isSecondHalf(since)) e.stopPropagation();
      }}
      onKeyDown={(e) => {
        // Only this closes, not Settings around it.
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCancel();
      }}
    >
      <p>
        Focusbox asks Google for two things: the list of your calendars, and permission to see and change events. It
        reads their names, times, places, notes and guests to show your day. It adds, changes or deletes an event only
        when you do that here.
      </p>
      <p>
        Your events come straight from Google to this computer. If you ask Claude a question, the names and times of the
        rest of today's events go to Anthropic, the company behind Claude.
      </p>
      <div className="account__row">
        <button ref={go} type="button" className="account__btn account__btn--primary" onClick={onContinue}>
          Continue to Google
        </button>
        <button type="button" className="account__btn" onClick={onCancel}>
          Not now
        </button>
        <button type="button" className="account__link" onClick={() => void openPrivacy()}>
          Privacy policy
        </button>
      </div>
    </div>
  );
}

/** The same over the main window, for the connect buttons beside the calendar. A real dialog: the
 *  event editor is one too, and only another one comes on top of it. */
export default function GoogleAsk({ onContinue, onCancel }: Props) {
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  // Read while rendering: the button below takes the focus before this component's own effect runs.
  const [from] = useState(() => document.activeElement as HTMLElement | null);
  const [since] = useState(() => performance.now());
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    // First in line: Escape must not also close the drawer or the day page underneath.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (from?.isConnected) from.focus({ preventScroll: true });
    };
  }, [from]);
  return (
    <dialog
      ref={dialog}
      className="modal google-dialog"
      aria-label="Connect Google Calendar"
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onClick={(e) => {
        // Beside it: the dialog itself is what gets a press on its backdrop.
        if (e.target === e.currentTarget && !isSecondHalf(since) && beside(e)) onCancel();
      }}
    >
      <header className="modal__head">
        <h2 className="modal__title">Connect Google Calendar</h2>
      </header>
      <GoogleAskText onContinue={onContinue} onCancel={onCancel} />
    </dialog>
  );
}

/** Its own padding counts as the dialog too. */
function beside(e: MouseEvent<HTMLDialogElement>): boolean {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}
