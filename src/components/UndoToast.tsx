interface Props {
  message: string;
  actionLabel: string;
  onAction: () => void;
  /** Sit above the update banner when both are showing. */
  lifted?: boolean;
  /** Stays until the problem is solved, so it keeps clear of the row at the bottom where people type. */
  stays?: boolean;
}

// Small in-app toast with one action, e.g. "Habit deleted · Undo". Built on the same idea as
// UpdateBanner (bottom-centre, role="status"). Toast.tsx can't be reused here: that is the
// page of a separate, click-through window owned by Rust, which can't hold a button.
export default function UndoToast({ message, actionLabel, onAction, lifted = false, stays = false }: Props) {
  return (
    <div className={`undo-toast${stays ? " undo-toast--stays" : ""}${lifted ? " undo-toast--lifted" : ""}`} role="status" aria-live="polite">
      <span className="undo-toast__text">{message}</span>
      <button type="button" className="undo-toast__btn" onClick={onAction}>
        {actionLabel}
      </button>
    </div>
  );
}
