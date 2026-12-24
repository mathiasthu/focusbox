import { decryptBlob, encryptBlob } from "./crypto";
import type { SyncApi } from "./api";
import { sameDoc } from "./merge";
import { isNotesDoc } from "./notesDoc";
import { isRefusedCopy } from "./sync";
import { newNotesConflictKey, type NotesValue } from "./syncTypes";

const CONFLICT_PREFIX = "notes_conflict:";

export interface ConflictMeta {
  key: string;
  updatedAt: number;
  /** only on this device: the server had no room for it (see SyncManager.keptNotes) */
  onThisDevice?: boolean;
}

export interface ConflictContent {
  key: string;
  doc: Record<string, unknown> | null;
  updatedAt: number;
  /** the stored note is broken; `doc` is null then, because showing it could blank the app */
  damaged?: boolean;
}

/** A backup as the app may use it, whatever is stored in it. */
export function conflictContent(key: string, value: unknown): ConflictContent {
  const v = (typeof value === "object" && value !== null ? value : {}) as { doc?: unknown; updated_at?: unknown };
  const updatedAt = typeof v.updated_at === "number" ? v.updated_at : 0;
  if (v.doc == null) return { key, doc: null, updatedAt };
  return isNotesDoc(v.doc) ? { key, doc: v.doc, updatedAt } : { key, doc: null, updatedAt, damaged: true };
}

/** Store a note as a new backup copy. A random key, so it can never land on an existing one. */
export async function pushConflictCopy(
  api: SyncApi,
  token: string,
  adk: Uint8Array,
  note: { doc: NotesValue["doc"]; updated_at: number },
): Promise<void> {
  const key = newNotesConflictKey();
  const text = JSON.stringify({ doc: note.doc, updated_at: note.updated_at });
  await api.pushBlob(token, { key, ...encryptBlob(text, adk, key), base_version: 0 });
}

/** Cheap: list conflict-copy keys from the manifest (no decryption). Newest first. */
export async function listConflicts(api: SyncApi, token: string): Promise<ConflictMeta[]> {
  const manifest = await api.getManifest(token);
  return manifest
    .filter((m) => m.key.startsWith(CONFLICT_PREFIX))
    .map((m) => {
      // Current keys are opaque (see newNotesConflictKey), so the display timestamp comes
      // from the manifest. Keys written before v0.2.19 embedded it as
      // `notes_conflict:<deviceId>-<updatedAtMs>`; still read those so old copies keep
      // showing their real edit time.
      const suffix = m.key.slice(CONFLICT_PREFIX.length);
      const dash = suffix.lastIndexOf("-");
      const legacyTs = dash >= 0 ? Number(suffix.slice(dash + 1)) : NaN;
      return {
        key: m.key,
        updatedAt: Number.isFinite(legacyTs) ? legacyTs : Date.parse(m.updated_at) || 0,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Fetch + decrypt one conflict copy. */
export async function getConflict(
  api: SyncApi,
  token: string,
  adk: Uint8Array,
  key: string,
): Promise<ConflictContent> {
  const blob = await api.getBlob(token, key);
  // Same framing rule as sync.pull(): the server does not get to substitute a different
  // blob for the one that was asked for.
  if (blob.key !== key) {
    throw new Error(`sync server answered "${key}" with blob "${blob.key}"`);
  }
  return conflictContent(key, JSON.parse(decryptBlob(blob.ciphertext, blob.nonce, adk, key)));
}

/** Delete a conflict copy server-side. */
export async function discardConflict(api: SyncApi, token: string, key: string): Promise<void> {
  await api.deleteBlob(token, key);
}

export interface RestoreResult {
  notes: NotesValue;
}

/** The chosen backup holds no usable note. Nothing was changed. */
export class DamagedCopyError extends Error {
  constructor() {
    super("This backup is damaged and can't be restored.");
    this.name = "DamagedCopyError";
  }
}

/**
 * Restore a conflict copy as the current note. If the current note has content and
 * differs from the copy, it is first pushed as a fresh conflict copy (so nothing is
 * lost); then the chosen copy becomes the new current note (updated_at = now → wins
 * LWW), and the restored blob is deleted. Returns the new current note to apply locally.
 * A network failure backing up the current note aborts the restore (nothing deleted).
 *
 * `kept` is a backup that exists only on this device; the caller removes that one itself.
 * `keepCopy` takes the current note when the server has no room for one more backup.
 */
export async function restoreConflict(opts: {
  api: SyncApi;
  token: string;
  adk: Uint8Array;
  key: string;
  current: NotesValue;
  now: number;
  kept?: ConflictContent;
  keepCopy?: (note: NotesValue) => Promise<void>;
}): Promise<RestoreResult> {
  const { api, token, adk, key, current, now } = opts;
  const restored = opts.kept ?? (await getConflict(api, token, adk, key));
  if (restored.damaged) throw new DamagedCopyError();

  const hasContent = current.doc !== null && current.doc !== undefined;
  const differs = !sameDoc(current, restored);
  if (hasContent && differs) {
    // Any failure stops here, BEFORE the restored copy is deleted, so the current note is
    // never lost. A full backup list is no failure when the device can keep the note.
    try {
      await pushConflictCopy(api, token, adk, current);
    } catch (e) {
      if (!isRefusedCopy(e) || !opts.keepCopy) throw e;
      await opts.keepCopy(current);
    }
  }

  if (!opts.kept) await api.deleteBlob(token, key);
  // Newer than what it replaces, also when that was written on a device whose clock is ahead.
  return { notes: { doc: restored.doc, updated_at: Math.max(now, current.updated_at + 1) } };
}

/** First ~max chars of plain text extracted from a TipTap JSON doc (for previews). */
export function notesPlainText(doc: Record<string, unknown> | null, max = 80): string {
  if (!doc) return "";
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as { text?: unknown; content?: unknown };
    if (typeof n.text === "string") parts.push(n.text);
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(doc);
  const text = parts.join(" ").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max) + "…" : text;
}
