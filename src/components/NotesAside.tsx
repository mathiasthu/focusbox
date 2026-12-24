// Notes the user set aside on the recovery screen (ErrorScreen.tsx), and the way back to them.
// Shows nothing for everyone else.
import { useEffect, useState } from "react";
import { notesPlainText } from "../lib/conflicts";
import { isNotesDoc } from "../lib/notesDoc";
import { notesAside, type AsideNotes } from "../lib/store";

/** The words in the notes, also when they are damaged or not a document at all. */
const wordsOf = (notes: unknown, max: number): string =>
  typeof notes === "string" ? notes.slice(0, max) : notesPlainText(notes as Record<string, unknown>, max);

export default function NotesAside({ onRestore }: { onRestore: (at: number) => Promise<void> }) {
  const [items, setItems] = useState<AsideNotes[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => notesAside().then(setItems, (e: unknown) => console.error("Focusbox: couldn't read the notes set aside.", e));
  useEffect(() => void refresh(), []);

  if (items.length === 0) return null;

  async function run(work: () => Promise<void>, failed: string) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      console.error("Focusbox: notes set aside.", e);
      setError(failed);
    }
    await refresh();
    setBusy(false);
  }

  return (
    <div className="setting setting--col">
      <span className="setting__label">Notes set aside</span>
      <ul className="account__conflicts-list">
        {items.map(({ at, notes }) => (
          <li key={at} className="account__conflict">
            <span className="account__conflict-meta">
              {new Date(at).toLocaleString()}
              {isNotesDoc(notes) ? "" : " · damaged, can't be restored"}
            </span>
            <span className="account__conflict-preview">{wordsOf(notes, 80) || "(empty)"}</span>
            <div className="account__row">
              {isNotesDoc(notes) ? (
                <button
                  type="button"
                  className="account__btn"
                  disabled={busy}
                  onClick={() => void run(() => onRestore(at), "Couldn't restore these notes. Please try again.")}
                >
                  Restore
                </button>
              ) : (
                <button
                  type="button"
                  className="account__btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await navigator.clipboard.writeText(wordsOf(notes, Infinity));
                      setCopied(at);
                    }, "Couldn't copy the text. Please try again.")
                  }
                >
                  {copied === at ? "Copied ✓" : "Copy the text"}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <span className="setting__hint">Restoring puts these notes on your page and sets aside what is there now.</span>
      {error && (
        <span className="account__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
