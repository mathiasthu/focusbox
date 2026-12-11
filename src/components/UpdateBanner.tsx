interface Props {
  version: string;
  busy: boolean;
  error: boolean;
  onRestart: () => void;
  onLater: () => void;
}

// Small bottom-centre popup once an update has been downloaded. It never restarts on its
// own; "Later" hides it until the next update check (or until the app quits).
export default function UpdateBanner({ version, busy, error, onRestart, onLater }: Props) {
  return (
    <div className="update-toast" role="status">
      <span className="update-toast__text">
        {error ? (
          "The update didn't install. Try again later."
        ) : (
          <>
            Focusbox <strong>{version}</strong> is ready
          </>
        )}
      </span>
      <button className="update-toast__btn" onClick={onRestart} disabled={busy}>
        {busy ? "Restarting…" : "Restart now"}
      </button>
      {!busy && (
        <button className="update-toast__later" onClick={onLater}>
          Later
        </button>
      )}
    </div>
  );
}
