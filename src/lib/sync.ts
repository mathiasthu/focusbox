import { encryptBlob, fingerprint, openBlob } from "./crypto";
import {
  canonicalJson,
  mergeHabits,
  mergeSettings,
  mergeTasks,
  resolveNotes,
  sameDoc,
  type NotesLineage,
} from "./merge";
import { normalizeHabits, type Habit } from "./habits";
import { isNotesDoc } from "./notesDoc";
import {
  KEY_HABITS,
  KEY_NOTES,
  KEY_SETTINGS,
  KEY_TASKS,
  VERSIONED_KEYS,
  clampStamp,
  newNotesConflictKey,
  type HabitsBlob,
  type NotesValue,
  type SettingsValue,
  type SyncedTask,
  type TasksBlob,
} from "./syncTypes";
import { ApiError, ConflictError, type BlobData, type ManifestEntry, type SyncApi } from "./api";

export interface LocalData {
  tasks: SyncedTask[];
  notes: NotesValue;
  settings: SettingsValue;
  habits: Habit[];
}

export interface SyncState extends NotesLineage {
  /** last-synced server version per blob key */
  versions: Record<string, number>;
  /** updated_at of the last successfully-synced notes (baseline for conflict detection) */
  notesBaseUpdatedAt: number | null;
  /** fingerprint of that note, and of the note on this device it replaced (see typedUnsynced) */
  notesSeen?: string;
  notesBefore?: string;
}

export function emptySyncState(): SyncState {
  return { versions: {}, notesBaseUpdatedAt: null };
}

/** The part of the state that describes the last synced note. */
export function notesBaseline(s: SyncState): Omit<SyncState, "versions"> {
  const { versions: _versions, ...notes } = s;
  return notes;
}

/** The state when it can't be said which note was synced last: the next sync counts both sides
 * as changed, so the one that loses is kept as a backup. */
export const unknownNotes = (s: SyncState): SyncState => ({ ...emptySyncState(), versions: s.versions });

export const docFingerprint = (doc: NotesValue["doc"]): string => fingerprint(canonicalJson(doc ?? null));

/**
 * At start: does the saved note hold text that was never synced?
 *
 * The time of an edit is only saved with a sync. After typing and quitting straight away, the
 * note on disk is new but still carries the time of the old one, and would count as unchanged.
 * The other way round, the app can close between saving the sync state and saving the note that
 * came with it. Then the note on disk is the one from before, and nothing was typed.
 * State saved by 0.2.66 can't tell the two apart (no `notesSeen`). It counts as typed, and the
 * caller must have the other note kept as a backup.
 */
export function typedUnsynced(state: SyncState, doc: NotesValue["doc"], editedHere = false): boolean {
  if (doc === null || state.notesBaseUpdatedAt === null) return false;
  if (editedHere) return true;
  const print = docFingerprint(doc);
  return print !== state.notesSeen && print !== state.notesBefore;
}

export interface SyncResult {
  local: LocalData;
  state: SyncState;
  conflicts: string[]; // keys of any notes conflict-copies written this run
}

const MAX_CONFLICT_RETRIES = 4;

/** Raised when the server's framing contradicts what this client already knows to be
 * true. Not a transport error and not retryable: the response is well-formed, it just
 * cannot have come from an honest server holding this account's data. */
export class SyncIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncIntegrityError";
  }
}

/** Every attempt to upload one blob found a newer version on the server. Worth another try
 * later; what it must not do is count as synced. */
export class SyncBusyError extends Error {
  constructor(key: string) {
    super(`"${key}" kept changing on the server`);
    this.name = "SyncBusyError";
  }
}

function stableEq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Non-timestamp numeric field: finite, but no clamp (ordering has no clock semantics). */
function finite(n: unknown, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

/**
 * Tracks whether ingest normalization actually rewrote anything this cycle.
 *
 * This has to feed the push decision, and the reason is the whole point of the clamp.
 * The `stableEq(merged, remote)` short-circuit below compares the merge result against
 * the ALREADY-NORMALIZED remote, so a clamp can never by itself make them differ — which
 * means the corrected value is never written back and the server keeps the poisoned one.
 * Because the clamp target is `now`, and `now` advances every cycle, the item is re-minted
 * as the newest thing in the account on every single sync: a deleted task outranks its own
 * tombstone forever, a note edit loses LWW forever, a setting reverts forever. Forcing the
 * push repairs the stored value once, after which the user's next edit is simply newer and
 * wins normally.
 */
interface Normalization {
  rewrote: boolean;
}

/**
 * One remote task made safe to show: the list and the notes assume text is a string. Only
 * what is wrong is replaced; fields this version doesn't know stay, because an older or newer
 * app that wrote them would otherwise put them back on every sync.
 */
function normalizeTask(raw: unknown, now: number, n: Normalization): SyncedTask | null {
  if (!isObj(raw) || (typeof raw.id !== "string" && typeof raw.id !== "number")) {
    n.rewrote = true; // nothing to merge it by
    return null;
  }
  const t = raw as unknown as SyncedTask;
  const id = String(t.id);
  const text = typeof t.text === "string" ? t.text : typeof t.text === "number" ? String(t.text) : "";
  const done = t.done === true;
  const order = finite(t.order, 0);
  let updated_at = clampStamp(t.updated_at, 0, now);
  // NaN !== NaN, so a garbage value counts as rewritten too — which is what we want.
  const repaired = id !== t.id || text !== t.text || done !== t.done || order !== t.order;
  if (repaired || updated_at !== t.updated_at) n.rewrote = true;
  // A device that still holds the broken item keeps its own copy on a tie, so be newer.
  if (repaired) updated_at += 1;
  return { ...t, id, text, done, updated_at, order };
}

function normalizeTasks(raw: unknown, now: number, n: Normalization): SyncedTask[] {
  if (!isObj(raw) || !Array.isArray(raw.items)) {
    n.rewrote = true;
    return [];
  }
  return raw.items.map((t) => normalizeTask(t, now, n)).filter((t) => t !== null);
}

/** Every version has written at least a theme and an accent. */
const isSettings = (v: unknown): v is SettingsValue =>
  isObj(v) && typeof v.theme === "string" && typeof v.accent === "string";

/**
 * Remote habits through the same parse as a local load (malformed entries dropped, fields
 * coerced, tombstones kept) with every timestamp — updated_at, meta_at, created_at and
 * each day's `at` — through the skew clamp. Anything the parse changed, dropped or
 * defaulted counts as a rewrite, so the repaired value is pushed back once (see
 * Normalization). Our own pushes are already canonical, so they come back unchanged.
 */
function normalizeRemoteHabits(raw: unknown, now: number, n: Normalization): Habit[] {
  const out = normalizeHabits(raw, now, (t) => clampStamp(t, 0, now));
  if (JSON.stringify(out) !== JSON.stringify(raw)) n.rewrote = true;
  return out;
}

/** The same note as far as the user can tell; `prev` doesn't count. */
function sameNote(a: NotesValue, b: NotesValue): boolean {
  return a.updated_at === b.updated_at && a.doc !== undefined && b.doc !== undefined && sameDoc(a, b);
}

function normalizeStamp(raw: unknown, now: number, n: Normalization): number {
  const value = clampStamp(raw, 0, now);
  if (value !== raw) n.rewrote = true;
  return value;
}

/**
 * One blob, decrypted. `value` is whatever a client once wrote: check it before use.
 * `known` is the version it must at least have. A blob in the old format counts as rewritten,
 * so it is stored again in the new one.
 */
async function pull(
  read: (key: string) => Promise<BlobData>,
  adk: Uint8Array,
  key: string,
  known: number,
  n: Normalization,
): Promise<{ value: unknown; version: number }> {
  const blob = await read(key);
  // The server does not get to decide which blob this is. A response labelled with a
  // different key than the one requested is a misroute — the precondition for serving
  // one blob's ciphertext as another's. (The AEAD binding in decryptBlob is the check
  // that actually holds against a lying server; this catches the honest-server bug
  // and reports it as what it is.)
  if (blob.key !== key) {
    throw new SyncIntegrityError(`sync server answered "${key}" with blob "${blob.key}"`);
  }
  const version = checkedVersion(key, blob.version, known);
  const { text, oldFormat } = openBlob(blob.ciphertext, blob.nonce, adk, key);
  if (oldFormat) n.rewrote = true;
  return { value: JSON.parse(text), version };
}

async function pushValue(
  api: SyncApi,
  token: string,
  adk: Uint8Array,
  key: string,
  value: unknown,
  baseVersion: number,
): Promise<number> {
  const { ciphertext, nonce } = encryptBlob(JSON.stringify(value), adk, key);
  const res = await api.pushBlob(token, {
    key,
    ciphertext,
    nonce,
    base_version: baseVersion,
  });
  return checkedVersion(key, res.version, baseVersion + 1);
}

/** Far beyond what any account can reach at one upload per version. */
const MAX_VERSION = 1_000_000_000;

const isVersion = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_VERSION;

/**
 * A version number from the server, refused when it can't be one or is older than what this
 * client already knows.
 *
 * Checked before it is used or remembered: one false, huge number used to be stored as the
 * version to never go below, and from then on every honest answer looked like a rollback.
 */
function checkedVersion(key: string, claimed: unknown, known: number): number {
  if (!isVersion(claimed)) throw new SyncIntegrityError(`sync server gave "${key}" an impossible version`);
  if (claimed < known) {
    throw new SyncIntegrityError(`sync server rolled "${key}" back from version ${known} to ${claimed}`);
  }
  return claimed;
}

/** Another device was faster: the version to start again from. Any other error goes on. */
function versionAfterConflict(e: unknown, key: string, known: number): number {
  if (e instanceof ConflictError) return checkedVersion(key, e.currentVersion, known);
  throw e;
}

/**
 * The server's claimed version for `key`, rejected if it moved backwards.
 *
 * `state.versions` was written on every cycle and read exactly once — to fill in
 * `base_version` for the *server* to check, which is worth nothing when the server is the
 * adversary. Checking it here is what makes it a real defense: a rollback (an old
 * ciphertext replayed, or the blob dropped entirely) can no longer be presented as the
 * current state and merged in as though the user's later edits never happened.
 */
function serverVersionFor(
  key: string,
  manifest: Map<string, number>,
  known: Record<string, number>,
): number {
  // An impossible number saved by an earlier version is no knowledge at all.
  const persisted = isVersion(known[key]) ? known[key] : 0;
  return checkedVersion(key, manifest.has(key) ? manifest.get(key) : 0, persisted);
}

/** A periodic check looks only at the four live blobs. Check the whole list even if
 * one already changed, so a missing or rolled-back key still stops the cycle. */
export function hasRemoteChanges(manifest: readonly ManifestEntry[], state: SyncState): boolean {
  const versions = new Map(manifest.map((m) => [m.key, m.version]));
  let changed = false;
  for (const key of VERSIONED_KEYS) {
    const current = serverVersionFor(key, versions, state.versions);
    if (current !== state.versions[key]) changed = true;
  }
  return changed;
}

/** Did the server say no to a backup copy (too many of them, too large)? Asking again won't
 * help then. A network or server failure is different: the whole run is tried again. So are
 * an expired sign-in (401) and a lapsed subscription (402), which have their own handling. */
export function isRefusedCopy(e: unknown): boolean {
  return e instanceof ApiError && e.status < 500 && e.status !== 401 && e.status !== 402;
}

/** `prev` for the next note this device uploads (see NotesValue.prev). */
export function nextNotesFrom(state: SyncState): number | undefined {
  return state.notesMine ? state.notesFrom : (state.notesBaseUpdatedAt ?? undefined);
}

/** The notes blob for a note this device wrote. No `prev` key at all when it is unknown. */
export function ownNotesValue(note: NotesValue, from: number | undefined): NotesValue {
  const value: NotesValue = { doc: note.doc ?? null, updated_at: note.updated_at };
  return from === undefined ? value : { ...value, prev: from };
}

/** Sync one full cycle: pull changed blobs, merge, push local contributions. */
export async function syncOnce(opts: {
  api: SyncApi;
  token: string;
  adk: Uint8Array;
  local: LocalData;
  state: SyncState;
  /** Only for a clean, idle device. Its poll already checked these versions. */
  manifest?: readonly ManifestEntry[];
  /** Phone appearance is local. Other settings still use the shared record. */
  preserveRemoteTheme?: boolean;
  /** A single kind of local edit on a previously synced device. */
  editedKey?: typeof KEY_HABITS | typeof KEY_NOTES;
  /** this device's clock, for the remote-timestamp skew clamp */
  now: number;
  /** Keep a backup copy the server refused. Must have saved it when it resolves; if it can't,
   * or isn't given, the run stops before the note it came from is overwritten. */
  keepCopy?: (note: NotesValue) => Promise<void>;
  /** Backups already written by earlier runs that did not finish. Pass the same list again on
   * a retry, or every retry on a bad connection adds the same backup once more. */
  saved?: NotesValue[];
}): Promise<SyncResult> {
  const { api, token, adk, now } = opts;
  const local: LocalData = { ...opts.local };
  const state: SyncState = { ...opts.state, versions: { ...opts.state.versions } };
  const conflicts: string[] = [];
  const saved = opts.saved ?? [];

  /** Put a note that is about to lose its place somewhere safe. */
  async function backUp(note: NotesValue): Promise<void> {
    if (saved.some((s) => sameDoc(s, note))) return;
    const copy: NotesValue = { doc: note.doc, updated_at: note.updated_at };
    const ckey = newNotesConflictKey();
    try {
      await pushValue(api, token, adk, ckey, copy, 0);
      conflicts.push(ckey);
    } catch (e) {
      if (!isRefusedCopy(e) || !opts.keepCopy) throw e;
      await opts.keepCopy(copy);
    }
    saved.push(copy);
  }

  const manifest = opts.manifest ?? await api.getManifest(token);
  const mv = new Map(manifest.map((m) => [m.key, m.version]));
  // Check every versioned key up front, so a rollback aborts before any blob is merged
  // or pushed rather than after the first one has already been applied.
  for (const k of VERSIONED_KEYS) serverVersionFor(k, mv, opts.state.versions);

  // Fetch the independent blobs together. Wait for every read, even on error, so a retry
  // never overlaps this batch. Decrypt, merge and write in the usual order below.
  // On a single-list edit, always reconcile that list as well as any changes from
  // another device. Startup, manual sync, retries and mixed edits read everything.
  const needsMerge = (key: string) =>
    (!opts.manifest && !opts.editedKey) || key === opts.editedKey ||
    !mv.has(key) || mv.get(key) !== opts.state.versions[key];
  const keys = VERSIONED_KEYS.filter((k) => needsMerge(k) && (mv.get(k) ?? 0) > 0);
  const replies = await Promise.allSettled(keys.map(async (key) => api.getBlob(token, key)));
  const initial = new Map<string, PromiseSettledResult<BlobData>>(keys.map((key, i) => [key, replies[i]]));
  async function read(key: string): Promise<BlobData> {
    const reply = initial.get(key);
    if (!reply) return api.getBlob(token, key);
    initial.delete(key); // after a version conflict we need a fresh copy
    if (reply.status === "rejected") throw reply.reason;
    return reply.value;
  }

  // ---- tasks: per-item LWW union ----
  if (needsMerge(KEY_TASKS)) {
    let serverV = serverVersionFor(KEY_TASKS, mv, opts.state.versions);
    for (let attempt = 0; ; attempt++) {
      if (attempt === MAX_CONFLICT_RETRIES) throw new SyncBusyError(KEY_TASKS);
      let remote: SyncedTask[] = [];
      let baseV = 0;
      const norm: Normalization = { rewrote: false };
      if (serverV > 0) {
        const pr = await pull(read, adk, KEY_TASKS, serverV, norm);
        remote = normalizeTasks(pr.value, now, norm);
        baseV = pr.version;
      }
      const merged = mergeTasks(local.tasks, remote);
      if (serverV > 0 && !norm.rewrote && stableEq(merged, remote)) {
        local.tasks = merged;
        state.versions[KEY_TASKS] = baseV;
        break;
      }
      try {
        const v = await pushValue(api, token, adk, KEY_TASKS, { items: merged } as TasksBlob, baseV);
        local.tasks = merged;
        state.versions[KEY_TASKS] = v;
        break;
      } catch (e) {
        serverV = versionAfterConflict(e, KEY_TASKS, serverV);
      }
    }
  }

  // ---- settings: LWW ----
  if (needsMerge(KEY_SETTINGS)) {
    let serverV = serverVersionFor(KEY_SETTINGS, mv, opts.state.versions);
    for (let attempt = 0; ; attempt++) {
      if (attempt === MAX_CONFLICT_RETRIES) throw new SyncBusyError(KEY_SETTINGS);
      let remote: SettingsValue | null = null;
      let baseV = 0;
      const norm: Normalization = { rewrote: false };
      let mine = local.settings;
      if (serverV > 0) {
        const pr = await pull(read, adk, KEY_SETTINGS, serverV, norm);
        const stamp = normalizeStamp(isObj(pr.value) ? pr.value.updated_at : undefined, now, norm);
        if (isSettings(pr.value)) remote = { ...pr.value, updated_at: stamp };
        else mine = { ...mine, updated_at: Math.max(mine.updated_at, stamp + 1) }; // not settings at all: put ours there
        baseV = pr.version;
      }
      // Carry the latest desktop theme through phone changes to other settings.
      // Read it again on every conflict retry, even if our accent change is newer.
      if (opts.preserveRemoteTheme) mine = { ...mine, theme: remote?.theme ?? "system" };
      const merged = remote ? mergeSettings(mine, remote) : mine;
      if (serverV > 0 && !norm.rewrote && stableEq(merged, remote)) {
        local.settings = merged;
        state.versions[KEY_SETTINGS] = baseV;
        break;
      }
      try {
        const v = await pushValue(api, token, adk, KEY_SETTINGS, merged, baseV);
        local.settings = merged;
        state.versions[KEY_SETTINGS] = v;
        break;
      } catch (e) {
        serverV = versionAfterConflict(e, KEY_SETTINGS, serverV);
      }
    }
  }

  // ---- notes: LWW with conflict-copy ----
  if (needsMerge(KEY_NOTES)) {
    let serverV = serverVersionFor(KEY_NOTES, mv, opts.state.versions);
    for (let attempt = 0; ; attempt++) {
      if (attempt === MAX_CONFLICT_RETRIES) throw new SyncBusyError(KEY_NOTES);
      let remote: NotesValue | null = null; // stays null when the server has no notes yet
      let baseV = 0;
      const norm: Normalization = { rewrote: false };
      let mine = local.notes;
      let from = nextNotesFrom(state);
      if (serverV > 0) {
        const pr = await pull(read, adk, KEY_NOTES, serverV, norm);
        baseV = pr.version;
        const raw = isObj(pr.value) ? pr.value : {};
        const stamp = normalizeStamp(raw.updated_at, now, norm);
        if (raw.doc == null || isNotesDoc(raw.doc)) {
          remote = { ...(raw as unknown as NotesValue), updated_at: stamp };
        } else {
          // Damaged: showing it would take the whole window down. Set it aside and put ours
          // in its place, newer than the damaged one so that devices holding it take ours.
          await backUp({ doc: raw.doc as NotesValue["doc"], updated_at: stamp });
          mine = { doc: mine.doc, updated_at: Math.max(mine.updated_at, stamp + 1) };
          // Ours can be older than the note the damaged one replaced. Say so, and a device that
          // has that note keeps a copy of it.
          from = state.notesBaseUpdatedAt ?? undefined;
        }
      }
      const res = remote
        ? resolveNotes(mine, remote, state.notesBaseUpdatedAt, state)
        : { current: mine, conflict: undefined };
      if (res.conflict) await backUp(res.conflict);
      const takesRemote = res.current === remote;
      // Compared on what the user sees. An older app stores a note again without `prev`; if
      // that counted as a change, the two versions would keep correcting each other.
      if (remote && !norm.rewrote && sameNote(res.current, remote)) {
        // Our own last upload, seen again, says nothing new about where it came from.
        if (remote.updated_at !== state.notesBaseUpdatedAt || !sameDoc(remote, local.notes)) {
          state.notesFrom = remote.prev;
          state.notesMine = false;
          state.notesBefore = docFingerprint(local.notes.doc);
        }
        state.notesSeen = docFingerprint(res.current.doc);
        local.notes = res.current;
        state.versions[KEY_NOTES] = baseV;
        state.notesBaseUpdatedAt = res.current.updated_at;
        break;
      }
      // The note that was there is in a backup now, or says the same as ours: nothing of it is
      // lost, so this edit counts as made after it.
      if (remote && !takesRemote && (res.conflict || sameDoc(mine, remote))) from = remote.updated_at;
      const value = takesRemote ? res.current : ownNotesValue(res.current, from);
      try {
        const v = await pushValue(api, token, adk, KEY_NOTES, value, baseV);
        state.notesBefore = takesRemote ? docFingerprint(local.notes.doc) : undefined;
        state.notesSeen = docFingerprint(value.doc);
        local.notes = res.current;
        state.versions[KEY_NOTES] = v;
        state.notesBaseUpdatedAt = value.updated_at;
        state.notesFrom = value.prev;
        state.notesMine = !takesRemote;
        break;
      } catch (e) {
        serverV = versionAfterConflict(e, KEY_NOTES, serverV);
      }
    }
  }

  // ---- habits: per-habit metadata LWW + per-day LWW union, tombstones ----
  // Same shape as the tasks block. Last, so a server that doesn't know this key yet can't
  // hold up the tasks/settings/notes pushes above it in the same cycle.
  if (needsMerge(KEY_HABITS)) {
    let serverV = serverVersionFor(KEY_HABITS, mv, opts.state.versions);
    for (let attempt = 0; ; attempt++) {
      if (attempt === MAX_CONFLICT_RETRIES) throw new SyncBusyError(KEY_HABITS);
      let remote: Habit[] = [];
      let baseV = 0;
      const norm: Normalization = { rewrote: false };
      if (serverV > 0) {
        const pr = await pull(read, adk, KEY_HABITS, serverV, norm);
        remote = normalizeRemoteHabits(isObj(pr.value) ? pr.value.items : undefined, now, norm);
        baseV = pr.version;
      }
      const merged = mergeHabits(local.habits, remote);
      if (serverV > 0 && !norm.rewrote && stableEq(merged, remote)) {
        local.habits = merged;
        state.versions[KEY_HABITS] = baseV;
        break;
      }
      try {
        const v = await pushValue(api, token, adk, KEY_HABITS, { items: merged } as HabitsBlob, baseV);
        local.habits = merged;
        state.versions[KEY_HABITS] = v;
        break;
      } catch (e) {
        serverV = versionAfterConflict(e, KEY_HABITS, serverV);
      }
    }
  }

  return { local, state, conflicts };
}
