// A line crossed off in the notes looks like a Todoist task that is still open. Asks instead
// of doing it: the match allows for typos, so it can be wrong. Same look as StartTimerPrompt.
interface Props {
  title: string;
  onDone: () => void;
  onDismiss: () => void;
}

export default function CrossedOffPrompt({ title, onDone, onDismiss }: Props) {
  return (
    <div className="start-prompt" role="status" aria-live="polite">
      <span className="start-prompt__text">Also mark “{title}” done in Todoist?</span>
      <span className="start-prompt__actions">
        <button type="button" className="btn btn--primary start-prompt__btn" onClick={onDone}>
          Mark done
        </button>
        <button type="button" className="btn start-prompt__btn" onClick={onDismiss}>
          No
        </button>
      </span>
    </div>
  );
}
