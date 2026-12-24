import { useEffect, useState } from "react";
import type { SyncController } from "../hooks/useSync";
import { DamagedCopyError, notesPlainText, type ConflictMeta } from "../lib/conflicts";

/** For backups the server had no room for. */
export function keptText(count: number): string {
  const which = count === 1 ? "One backup is" : `${count} backups are`;
  return `${which} only on this device, because your account may have no room left. Discard backups you don't need, and Focusbox uploads the rest.`;
}

export default function NotesConflicts({ sync }: { sync: SyncController }) {
  const [items, setItems] = useState<ConflictMeta[] | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [damaged, setDamaged] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function refresh() {
    try {
      setItems(await sync.listConflicts());
    } catch {
      setItems([]);
    }
    setConfirmKey(null);
  }

  // load the list once when signed in, and again when a backup was kept on this device
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync.keptNotes]);

  // lazily fetch previews when expanded
  useEffect(() => {
    if (!expanded || !items) return;
    for (const it of items) {
      if (previews[it.key] !== undefined) continue;
      void sync
        .getConflict(it.key)
        .then((c) => {
          if (c.damaged) setDamaged((d) => [...d, it.key]);
          setPreviews((p) => ({
            ...p,
            [it.key]: c.damaged ? "Damaged, can't be restored" : notesPlainText(c.doc) || "(empty)",
          }));
        })
        .catch(() => setPreviews((p) => ({ ...p, [it.key]: "(unreadable)" })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, items]);

  if (!items || items.length === 0) return null;

  async function restore(key: string) {
    setBusyKey(key);
    setError(null);
    try {
      await sync.restoreConflict(key);
      await refresh();
    } catch (e) {
      setError(e instanceof DamagedCopyError ? e.message : "Couldn't restore this backup. Please try again.");
    } finally {
      setBusyKey(null);
    }
  }
  async function discard(key: string) {
    setBusyKey(key);
    setError(null);
    try {
      await sync.discardConflict(key);
      await refresh();
    } catch {
      setError("Couldn't discard this backup. Please try again.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="account__conflicts">
      {sync.keptNotes > 0 && (
        <span className="account__error">
          {keptText(sync.keptNotes)}
        </span>
      )}
      <button className="account__link" onClick={() => setExpanded((v) => !v)}>
        Notes backups ({items.length})
        {sync.hadNotesConflict && <span className="account__conflicts-new" title="A new backup was saved this session"> •</span>}{" "}
        {expanded ? "▾" : "▸"}
      </button>
      {expanded && (
        <ul className="account__conflicts-list">
          {items.map((it) => (
            <li key={it.key} className="account__conflict">
              <span className="account__conflict-meta">
                {new Date(it.updatedAt).toLocaleString()}
                {it.onThisDevice ? " · only on this device" : ""}
              </span>
              <span className="account__conflict-preview">{previews[it.key] ?? "…"}</span>
              <div className="account__row">
                {damaged.includes(it.key) ? null : confirmKey === it.key ? (
                  <button
                    className="account__btn account__btn--primary"
                    disabled={busyKey !== null}
                    onClick={() => void restore(it.key)}
                  >
                    Replace current note
                  </button>
                ) : (
                  <button
                    className="account__btn"
                    disabled={busyKey !== null}
                    onClick={() => setConfirmKey(it.key)}
                  >
                    Restore
                  </button>
                )}
                <button
                  className="account__btn"
                  disabled={busyKey !== null}
                  onClick={() => void discard(it.key)}
                >
                  Discard
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <span className="account__error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
