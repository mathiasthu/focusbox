import {
  createAccount,
  startLogin,
  completeLogin,
  adkToBase64,
  adkFromBase64,
  recoverWithKey,
  rewrapForNewPassword,
  recoveryAuthHashFromKey,
  regenerateRecoveryKey,
  encryptBlob,
  ownerTagFromAdk,
  fingerprint,
  type RegeneratedRecovery,
} from "./crypto";
import {
  listConflicts as listConflictsFn,
  getConflict as getConflictFn,
  restoreConflict as restoreConflictFn,
  discardConflict as discardConflictFn,
  conflictContent,
  pushConflictCopy,
  notesPlainText,
  type ConflictMeta,
  type ConflictContent,
} from "./conflicts";
import {
  ApiError,
  ConflictError,
  PaymentRequiredError,
  UnauthorizedError,
  type AuthApi,
  type BillingApi,
  type ManifestEntry,
  type Plan,
  type SyncApi,
  type Tokens,
} from "./api";
import {
  docFingerprint,
  emptySyncState,
  hasRemoteChanges,
  isRefusedCopy,
  nextNotesFrom,
  notesBaseline,
  ownNotesValue,
  syncOnce,
  typedUnsynced,
  unknownNotes,
  SyncBusyError,
  SyncIntegrityError,
  type LocalData,
  type SyncState,
} from "./sync";
import { sameDoc } from "./merge";
import { isNotesDoc } from "./notesDoc";
import { checkedStripeUrl } from "./stripeUrl";
import { noPlan, planActive, planState, type PlanRecord } from "./plan";
import type { NoteEdit } from "./store";
import { clampStamp, KEY_HABITS, KEY_NOTES, newNotesConflictKey, type NotesValue } from "./syncTypes";
import type { SyncPersist } from "./syncStore";
import type { Habit } from "./habits";
import {
  emptyOwnerRecord,
  normalizeOwnerRecord,
  trimStash,
  withKept,
  MAX_STASHED_OWNERS,
  UNKNOWN_OWNER_TAG,
  type KeptNote,
  type OwnerRecord,
} from "./syncOwner";

// "paused" = subscription inactive; writes are gated, the local app keeps working.
export type SyncStatus = "signed-out" | "idle" | "syncing" | "error" | "needs-relogin" | "paused";
export type { Plan };
export type { ConflictMeta, ConflictContent };

/** What the app exposes to the manager (current local state, no sync timestamps). */
export interface LocalSnapshot {
  tasks: LocalData["tasks"];
  notesDoc: Record<string, unknown> | null;
  /** All habits including tombstones (the full synced list, not the visible one). */
  habits: Habit[];
  settings: {
    theme: string;
    accent: string;
    spotifyEnabled: boolean;
    showTasks: boolean;
    menubarTimer: boolean;
    chime: boolean;
    chimeSound: string;
  };
  /** The cursor is in the notes. Text typed there that isn't synced yet then counts as the newest. */
  editingNotes?: boolean;
  /** Saved alongside the browser's local note. See noteEditToken. */
  noteEdit?: NoteEdit;
}

/** What the manager hands back after a merge for the app to apply. */
export interface MergedSnapshot {
  tasks: LocalData["tasks"];
  notesDoc: Record<string, unknown> | null;
  habits: Habit[];
  settings: {
    theme: string;
    accent: string;
    spotifyEnabled: boolean;
    showTasks: boolean;
    menubarTimer: boolean;
    chime: boolean;
    chimeSound: string;
  };
}

/**
 * A previous account's tasks/notes/habits, set aside on this install and still recoverable.
 *
 * Surfacing this is the whole point: the stash was invisible, so the sequence "delete
 * account → sign up again" emptied the app with no error, no notice, and no route back —
 * the entry is keyed by the owner tag of an account whose server record is gone, and
 * re-registering the same email mints a fresh ADK and therefore a different tag. The data
 * was sitting in focusbox.json the whole time, reachable only by editing JSON by hand.
 */
export interface StashedOwner {
  /** opaque owner tag; the UI never shows it, it only round-trips it back to restore/discard */
  tag: string;
  taskCount: number;
  /** live (non-deleted) habits; 0 for records written before habits synced */
  habitCount: number;
  notePreview: string;
  savedAt: number;
}

export interface SyncSnapshot {
  status: SyncStatus;
  email: string | null;
  lastSyncedAt: number | null;
  lastError: string | null;
  recoveryKey: string | null;
  /** true when `recoveryKey` is a REPLACEMENT for a key the user already had, so the
   * panel can say the old one has stopped working. */
  recoveryKeyIsRotation: boolean;
  /** A replacement made by prepareRecoveryKey() that does NOT work yet: the old key stays
   * valid until activateRecoveryKey() succeeds. Shown first, so it can't get lost. */
  newRecoveryKey: string | null;
  /** An attempt to activate it got no answer: either key could be the working one. */
  newRecoveryKeyUnsure: boolean;
  /** The sign-in ran out or was ended elsewhere: nothing syncs until the user logs in again.
   * Unlike `status` this doesn't change while the app tries once more. */
  signInExpired: boolean;
  /** Something on this device may not be on the server yet: an unsaved change, a failed or
   * paused sync, or a backup there was no room for. Erasing now could lose it for good. */
  notUploaded: boolean;
  /** Notes backups that exist only on this device because the account has too many. */
  keptNotes: number;
  /** true once a notes conflict-copy was saved this session (surfaced as a hint). */
  hadNotesConflict: boolean;
  /** data belonging to accounts that previously used this install (see StashedOwner) */
  stashedOwners: StashedOwner[];
  /** set when THIS session's sign-in set the working data aside, so the UI can explain
   * why the app looks empty instead of leaving the user to guess. */
  dataSetAsideThisSession: boolean;
  /**
   * WHY it was set aside, because the two cases warrant different words.
   *
   * "other-account" is certain: a real owner tag was on disk and it wasn't this account's.
   * "unknown" is a guess — the install had no ownership marker at all, which covers both a
   * previous account that signed out under a build predating the marker AND (far more
   * commonly) someone who has used Focusbox locally for months and is only now creating
   * their first account. Telling that second person their own notes "belong to a different
   * account" is simply false, and it lands at the worst possible moment.
   */
  dataSetAsideReason: "other-account" | "unknown" | null;
  // --- subscription (from GET /account/me) ---
  billingEnabled: boolean; // false → free/open, no billing UI
  syncEnabled: boolean; // may this account write to sync right now?
  subscriptionStatus: string; // none|trialing|active|past_due|canceled|...
  currentPeriodEnd: number | null; // epoch ms
  /** may this account still start the free trial? */
  trialAvailable: boolean;
  /** Does this account have the plan, by the server's last answer? Null until there is one in
   * this run. For the account screens; whether the paid parts are open is usePlan() (plan.ts),
   * which also knows the answer of an earlier run. */
  hasPlan: boolean | null;
  /** "waiting": a payment page was opened and the account is being asked until the plan is there.
   * "over": that took too long. */
  paymentWait: "waiting" | "over" | null;
}

/** How often, and for how long, a payment is looked for after the payment page opened. */
const PAYMENT_CHECK_MS = 5_000;
const PAYMENT_WAIT_MS = 10 * 60_000;
/** An answer that takes longer than this is asked for again. */
const PAYMENT_ANSWER_MS = 15_000;

export type AccountErrorCode =
  | "wrong_password"
  | "too_many_tries"
  | "no_answer"
  | "not_done"
  | "already_subscribed"
  | "bad_address"
  | "erase_incomplete";

/** An error whose message can be shown to the user as it is. */
export class AccountError extends Error {
  constructor(
    public code: AccountErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AccountError";
  }
}

/** An answer that arrived after its sign-in had ended. Internal, never shown. */
class SessionEnded extends Error {}

/** Injectable timer seam so tests can drive debounce + offline backoff deterministically. */
export interface Scheduler {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const defaultScheduler: Scheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface SyncManagerDeps {
  api: SyncApi & AuthApi & BillingApi;
  now: () => number;
  persist: {
    load: () => Promise<SyncPersist | null>;
    /** The last load found nothing because reading failed, not because nobody is signed in. */
    unreadable?: () => boolean;
    save: (p: SyncPersist) => Promise<void>;
    clear: () => Promise<void>;
    newDeviceId: () => string;
    /** Can another window change the saved session? True for browser tabs. */
    shared?: boolean;
  };
  /** Which account the local tasks/notes belong to. Survives logout on purpose — see
   * syncOwner.ts; without it a co-user's sign-in adopts the previous account's data. */
  owner: {
    load: () => Promise<OwnerRecord | null>;
    save: (r: OwnerRecord) => Promise<void>;
  };
  /** What this computer remembers about the paid plan (plan.ts). Only a real answer of the server
   * and "nobody is signed in" are saved. `forget` goes back to "no answer yet". */
  plan?: {
    load: () => PlanRecord | null;
    save: (r: PlanRecord) => void;
    forget: () => void;
  };
  getLocal: () => LocalSnapshot;
  onMerged: (m: MergedSnapshot) => void;
  onChange: () => void;
  /** Write what the app has not saved yet to disk now instead of a moment later. False when the
   * notes could not be saved. */
  flushLocal?: () => Promise<boolean>;
  /** Remove everything else the app saved on this device (eraseDevice.ts). */
  eraseDevice?: (opts: { includeKeys: boolean; allAccounts: boolean }) => Promise<void>;
  /** Start the window again from what is saved: the only way to drop every copy in memory. */
  restart?: () => void;
  preserveRemoteTheme?: () => boolean;
  debounceMs?: number;
  scheduler?: Scheduler;
}

/** A saved note, or null when it is damaged and would blank the app. */
function usableDoc(doc: Record<string, unknown> | null): Record<string, unknown> | null {
  return doc === null || isNotesDoc(doc) ? doc : null;
}

/** Turn the raw stash into something a person can recognize, newest first. */
function describeStash(stash: OwnerRecord["stash"]): StashedOwner[] {
  return Object.entries(stash)
    .map(([tag, s]) => ({
      tag,
      taskCount: (s.tasks ?? []).filter((t) => !t.deleted).length,
      habitCount: (s.habits ?? []).filter((h) => !h.deleted).length,
      notePreview: notesPlainText(s.notesDoc ?? null, 60),
      savedAt: s.savedAt ?? 0,
    }))
    .sort((a, b) => b.savedAt - a.savedAt);
}

function messageFor(e: unknown, fallback: string): string {
  if (e instanceof SyncIntegrityError) {
    // Deliberately terminal, not retried: the response was well-formed, it just can't have
    // come from an honest server holding this account's data. Logging out and back in
    // clears the local sync bookkeeping and starts over, which is the honest remedy if the
    // server really did lose data (e.g. restored from an older backup).
    return "Sync stopped — the server's reply didn't match this account's data, so nothing was changed. Log out and back in to start over.";
  }
  if (e instanceof AccountError) return e.message;
  if (e instanceof UnauthorizedError) return "Incorrect email or password.";
  if (e instanceof ApiError) return `Sync server error (${e.status}).`;
  if (e instanceof TypeError) return "Couldn't reach the sync server.";
  return fallback;
}

/** Did the server itself say no? Then nothing was changed. Without an answer, or with an
 * error from something in between, the request may still have been carried out. */
const saidNo = (e: unknown): e is ApiError => e instanceof ApiError && e.status < 500;

/** Backups on this device are listed next to those on the server, under a key of their own. */
const KEPT_PREFIX = "this-device:";

export class SyncManager {
  private d: Required<SyncManagerDeps>;

  private email: string | null = null;
  private accessToken = "";
  private refreshToken = "";
  private adk: Uint8Array | null = null;
  private deviceId = "";
  private state: SyncState = emptySyncState();
  private settingsUpdatedAt = 0;
  // Resizing a tab while changes are queued must not change which mode it may upload.
  private pendingTheme?: "preserve" | "edited";
  private notesUpdatedAt = 0;
  /** the notes were changed since the app started; until then their time can be a guess (init) */
  private notesTouched = false;
  /** Keep the previous tag until onMerged. While persistIdentity waits, state can be ahead of the screen. */
  private appliedNoteEdit?: string;
  // Tasks have no blob-level updated_at, so we track a per-session "last local task
  // change" clock and the value captured when the current cycle's snapshot was frozen,
  // to detect a task edit that lands mid-cycle (same staleness guard as settings/notes).
  private tasksUpdatedAt = 0;
  private snapshotTasksUpdatedAt = 0;
  // Same per-session clock for habits (they have no blob-level updated_at either).
  private habitsUpdatedAt = 0;
  private snapshotHabitsUpdatedAt = 0;
  /** Set when a sign-in swapped the working data because it belonged to another account.
   * While it is set, getLocal() is NOT trusted for tasks/notes/habits: the app applies onMerged
   * asynchronously, so a read could still return the previous owner's data and push it
   * into this account (the hazard restoreConflict() documents). Cleared by the first
   * user-driven local change, and kept in step with each cycle's applied result. */
  private localOverride: LocalSnapshot | null = null;
  /** Owner tag of an account switch whose data couldn't be saved yet (see finishClaim). */
  private unfinishedClaim: string | null = null;

  private status: SyncStatus = "signed-out";
  private lastSyncedAt: number | null = null;
  private lastError: string | null = null;
  private recoveryKey: string | null = null;
  private recoveryKeyIsRotation = false;
  private nextRecovery: RegeneratedRecovery | null = null;
  private nextRecoveryUnsure = false;
  /** A password reset that got no answer. If its password turns out to work, this is the
   * recovery key that goes with it, and the only copy there is. */
  private lostReset: { email: string; authHash: string; recoveryKey: string } | null = null;
  private signInExpired = false;
  private hadNotesConflict = false;
  private kept: KeptNote[] = [];
  /** The server had no room for the last one: don't offer them again on every sync. */
  private keptRefused = false;
  private uploadingKept = false;
  private stashedOwners: StashedOwner[] = [];
  private dataSetAsideThisSession = false;
  private dataSetAsideReason: "other-account" | "unknown" | null = null;

  private billingEnabled = false;
  private syncEnabled = true; // assume open until /account/me says otherwise
  private subscriptionStatus = "none";
  private currentPeriodEnd: number | null = null;
  private trialAvailable = true;
  private hasPlan: boolean | null = null;
  private paymentWait: SyncSnapshot["paymentWait"] = null;
  private paymentUntil = 0;
  private paymentTimer: unknown = null;

  /**
   * Counts sign-ins and sign-outs. Everything that waits for an answer remembers the number it
   * started with and stops when it changed. Checking for "signed out" is not enough: by the
   * time a slow answer arrives, someone else can be signed in, and it would land in their data.
   */
  private session = 0;
  /** Is this tab's session the saved one? Only then does its disappearance mean a sign-out. */
  private sessionSaved = false;
  /** the sync that is running now */
  private active: Promise<void> | null = null;
  private queued = false;
  private checking: number | null = null;
  private singleEdit?: typeof KEY_NOTES | typeof KEY_HABITS;
  private lastTapAt = -Infinity;
  private tapDeadline: number | null = null;
  private rateLimited = false;
  /** Backups written by a sync that didn't finish; its retry must not write them again. */
  private savedCopies: NotesValue[] = [];
  /** Local changes so far, and how many of them a finished sync has taken along. */
  private changes = 0;
  private uploadedChanges = -1;
  private debounceTimer: unknown = null;
  private backoffHandle: unknown = null;
  private backoffMs = 0;
  private readonly backoffBaseMs = 2000;
  private readonly backoffCapMs = 60000;

  constructor(deps: SyncManagerDeps) {
    this.d = {
      preserveRemoteTheme: () => false,
      debounceMs: 800,
      scheduler: defaultScheduler,
      flushLocal: async () => true,
      eraseDevice: async () => {},
      restart: () => {},
      plan: { load: () => null, save: () => {}, forget: () => {} },
      ...deps,
    };
  }

  private get notUploaded(): boolean {
    return this.adk !== null && (this.uploadedChanges !== this.changes || this.kept.length > 0);
  }

  /** Closing Settings does not mean the user saved a new recovery key.
   * Check the live manager again after flushing local edits. */
  canAutoReload(): boolean {
    // This choice can outlive the sync debounce during an offline retry.
    const pendingAppearance = this.adk && this.syncEnabled && !this.signInExpired && this.pendingTheme;
    return !pendingAppearance && !this.signingIn && !this.active && this.debounceTimer === null &&
      !this.recoveryKey && !this.nextRecovery && !this.lostReset && (!this.adk || this.sessionSaved);
  }

  snapshot(): SyncSnapshot {
    return {
      status: this.status,
      email: this.email,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      recoveryKey: this.recoveryKey,
      recoveryKeyIsRotation: this.recoveryKeyIsRotation,
      newRecoveryKey: this.nextRecovery?.recoveryKey ?? null,
      newRecoveryKeyUnsure: this.nextRecoveryUnsure,
      signInExpired: this.signInExpired,
      notUploaded: this.notUploaded,
      keptNotes: this.kept.length,
      hadNotesConflict: this.hadNotesConflict,
      stashedOwners: this.stashedOwners,
      dataSetAsideThisSession: this.dataSetAsideThisSession,
      dataSetAsideReason: this.dataSetAsideReason,
      billingEnabled: this.billingEnabled,
      syncEnabled: this.syncEnabled,
      subscriptionStatus: this.subscriptionStatus,
      currentPeriodEnd: this.currentPeriodEnd,
      trialAvailable: this.trialAvailable,
      hasPlan: this.hasPlan,
      paymentWait: this.paymentWait,
    };
  }

  /** Resume a persisted session (called once on startup). */
  async init(): Promise<void> {
    const p = await this.d.persist.load();
    if (!p) {
      // No session to resume — but this is still the one moment we can establish who owns
      // the local data, and it MUST NOT be skipped. claimResumedSession() (the migration
      // backfill for installs predating the owner marker) is only reached further down,
      // on the has-a-session path. An install that signed out before upgrading therefore
      // never got backfilled on any launch, leaving its data marked "unowned" — so the
      // next account to sign in adopted it and pushed someone else's tasks and notes into
      // its own cloud blobs.
      await this.establishOwnerBaseline();
      await this.refreshStashes();
      this.status = "signed-out";
      // Not after a read that failed: that person is signed in, and what was remembered stays.
      if (!this.d.persist.unreadable?.()) this.d.plan.save(noPlan(this.d.now()));
      this.emit();
      return;
    }
    this.email = p.email;
    this.accessToken = p.accessToken;
    this.refreshToken = p.refreshToken;
    this.adk = adkFromBase64(p.adk);
    this.deviceId = p.deviceId;
    this.state = p.state ?? emptySyncState();
    this.settingsUpdatedAt = p.settingsUpdatedAt ?? 0;
    this.notesUpdatedAt = p.notesUpdatedAt ?? 0;
    this.sessionSaved = true;
    try {
      await this.claimResumedSession();
    } catch (e) {
      // Someone else's data is in the app and could not be set aside. Syncing now would upload
      // it to this account, so stay signed out for this run; the saved session is kept.
      console.error("Focusbox: couldn't set aside another account's data, not syncing.", e);
      this.resetSession();
      this.emit();
      return;
    }
    // A start that couldn't read the saved sign-in took this computer for signed out and wrote
    // "no plan". That isn't an answer about this account, so it is open again until there is one.
    if (this.othersPlan(this.adk)) this.d.plan.forget();
    const local = this.localOverride ?? this.d.getLocal();
    this.appliedNoteEdit = this.noteEditToken();
    // An untick can match the previous *or current* baseline. The preceding tick
    // may already be on the server even though its reply never reached this phone.
    const editedAt = local.noteEdit && local.noteEdit.base === this.appliedNoteEdit
      ? clampStamp(local.noteEdit.at, 0, this.d.now()) : 0;
    if (typedUnsynced(this.state, local.notesDoc, editedAt > (this.state.notesBaseUpdatedAt ?? 0))) {
      this.notesUpdatedAt = Math.max(this.notesUpdatedAt, editedAt, (this.state.notesBaseUpdatedAt ?? 0) + 1);
      // Without a fingerprint it can also be the older one of the two. Then nothing is known
      // about what was synced last, and the first sync keeps a copy of the note that loses.
      if (this.state.notesSeen === undefined) this.state = unknownNotes(this.state);
    }
    await this.loadKept();
    await this.refreshStashes();
    this.status = "idle";
    this.emit();
    await this.refreshAccount();
    await this.syncNow();
  }

  /**
   * Write an ownership record on an install that has never had one, so "no record" stops
   * meaning two different things.
   *
   * The record's mere existence is the migration marker. Once it is written, a later
   * absence of a tag genuinely means "nobody has ever owned this data"; before it is
   * written, absence is ambiguous — it could equally be a pre-marker install whose owner
   * signed out. The two are indistinguishable on disk, so the tie is broken by whether
   * there is anything to protect:
   *
   *  - data present → UNKNOWN_OWNER_TAG. Never equal to a real tag, so no account adopts
   *    it; it is set aside intact and offered back through the stash UI in one click.
   *  - nothing present → tag stays null. A genuinely fresh install, so the first account
   *    to sign in still adopts the tasks the user types before signing up.
   *
   * Non-fatal: a failed write just leaves the pre-existing behavior for one more launch.
   */
  private async establishOwnerBaseline(): Promise<void> {
    try {
      if (normalizeOwnerRecord(await this.d.owner.load()) !== null) return; // already marked
      const local = this.d.getLocal();
      const hasData =
        local.tasks.length > 0 || local.notesDoc !== null || (local.habits ?? []).length > 0;
      await this.d.owner.save({ tag: hasData ? UNKNOWN_OWNER_TAG : null, stash: {} });
    } catch (e) {
      console.error("Focusbox: couldn't record which account owns the local data.", e);
    }
  }

  /** While true, the saved session is empty or about to change by our own hand. */
  private signingIn = false;

  private async whileSigningIn(work: () => Promise<void>): Promise<void> {
    this.signingIn = true;
    try {
      await work();
    } finally {
      this.signingIn = false;
    }
  }

  signup(email: string, password: string): Promise<void> {
    return this.whileSigningIn(() => this.doSignup(email, password));
  }
  login(email: string, password: string): Promise<void> {
    return this.whileSigningIn(() => this.doLogin(email, password));
  }
  recover(email: string, recoveryKey: string, newPassword: string): Promise<void> {
    return this.whileSigningIn(() => this.doRecover(email, recoveryKey, newPassword));
  }

  private async doSignup(emailRaw: string, password: string): Promise<void> {
    const email = emailRaw.trim().toLowerCase();
    this.status = "syncing";
    this.lastError = null;
    this.emit();
    try {
      const created = await createAccount(email, password);
      const tokens = await this.d.api.signup(email, created.signup);
      await this.claimLocalData(created.session.adk);
      this.setIdentity(email, tokens.access_token, tokens.refresh_token, created.session.adk, {
        notesUpdatedAt: this.d.now(),
        settingsUpdatedAt: this.d.now(),
      });
      await this.loadKept();
      this.recoveryKey = created.recoveryKey; // shown once
      this.recoveryKeyIsRotation = false;
      await this.persistBestEffort(); // resume-only; a persistent failure resurfaces in syncNow
      await this.refreshAccount(); // learn billing/sync_enabled before attempting a push
      await this.syncNow(); // push local data up (skipped if a subscription is required)
    } catch (e) {
      this.status = "error";
      this.lastError =
        e instanceof ApiError && e.status === 409
          ? "An account with that email already exists."
          : messageFor(e, "Couldn't create the account.");
      this.emit();
      throw e;
    }
  }

  private async doLogin(emailRaw: string, password: string): Promise<void> {
    const email = emailRaw.trim().toLowerCase();
    this.status = "syncing";
    this.lastError = null;
    this.emit();
    try {
      const start = startLogin(email, password);
      const res = await this.d.api.login(email, start.auth_hash);
      const session = completeLogin(start.encKey, res.wrapped_adk);
      await this.signInAs(email, res, session.adk);
      if (this.lostReset?.email === email && this.lostReset.authHash === start.auth_hash) {
        // So the reset did go through, and with it the recovery key nobody has seen yet.
        this.recoveryKey = this.lostReset.recoveryKey;
        this.recoveryKeyIsRotation = true;
      }
      this.lostReset = null;
      await this.persistBestEffort(); // resume-only; a persistent failure resurfaces in syncNow
      await this.refreshAccount();
      await this.syncNow();
    } catch (e) {
      this.status = "error";
      this.lastError = messageFor(e, "Couldn't log in.");
      this.emit();
      throw e;
    }
  }

  private async doRecover(emailRaw: string, recoveryKey: string, newPassword: string): Promise<void> {
    const email = emailRaw.trim().toLowerCase();
    this.status = "syncing";
    this.lastError = null;
    this.emit();
    // A reset for this address was sent before and got no answer. If it worked, its key is used up.
    const mayBeReset = this.lostReset?.email === email;
    try {
      const rah = recoveryAuthHashFromKey(recoveryKey);
      const start = await this.d.api.recoverStart(email, rah);
      const adk = await recoverWithKey(recoveryKey, start.recovery_wrapped_adk);
      const rewrapped = await rewrapForNewPassword(email, newPassword, adk);
      // Burn the key that authorized this reset. Whoever ran the flow proved they hold it,
      // so leaving it valid hands an attacker a permanent second credential — and leaves
      // the legitimate owner able only to reset the password back and forth forever.
      const nextRecovery = regenerateRecoveryKey(adk);
      let tokens: Tokens;
      try {
        tokens = await this.d.api.recoverComplete({
          email,
          recovery_auth_hash: rah,
          new_auth_hash: rewrapped.auth_hash,
          new_wrapped_adk: rewrapped.wrapped_adk,
          kdf_params: rewrapped.kdf_params,
          new_recovery_wrapped_adk: nextRecovery.recovery_wrapped_adk,
          new_recovery_auth_hash: nextRecovery.recovery_auth_hash,
        });
      } catch (e) {
        if (saidNo(e)) throw e;
        // No answer: the reset may have worked, and then the old password and the old recovery
        // key are both dead. The new password knows.
        this.lostReset = { email, authHash: rewrapped.auth_hash, recoveryKey: nextRecovery.recoveryKey };
        tokens = await this.checkLostReset(email, rewrapped.auth_hash);
      }
      this.lostReset = null;
      await this.signInAs(email, tokens, adk);
      this.recoveryKey = nextRecovery.recoveryKey; // shown once, replaces the used one
      this.recoveryKeyIsRotation = true;
      await this.persistBestEffort();
      await this.refreshAccount();
      await this.syncNow();
    } catch (e) {
      this.status = "error";
      this.lastError =
        e instanceof UnauthorizedError
          ? mayBeReset
            ? "Recovery key or email is incorrect, or the reset has already worked. Try to log in with your new password."
            : "Recovery key or email is incorrect."
          : messageFor(e, "Couldn't reset your password.");
      this.emit();
      throw e;
    }
  }

  /** Did the reset whose answer got lost go through? Signs in with its password to find out. */
  private async checkLostReset(email: string, authHash: string): Promise<Tokens> {
    try {
      return await this.d.api.login(email, authHash);
    } catch (e) {
      if (e instanceof UnauthorizedError) {
        throw new AccountError("not_done", "The connection dropped and the reset didn't go through. Please try again.");
      }
      throw new AccountError(
        "no_answer",
        "The connection dropped, so the reset may have worked. Try to log in with your new password first.",
      );
    }
  }

  /** Take over a sign-in after a login or a password reset. */
  private async signInAs(email: string, tokens: Tokens, adk: Uint8Array): Promise<void> {
    const again = this.adk !== null && ownerTagFromAdk(this.adk) === ownerTagFromAdk(adk);
    const local = await this.claimLocalData(adk);
    if (again && this.localOverride === null) {
      // The same account, whose sign-in had run out. Everything this device knows about its
      // last sync still holds. Starting from nothing would date the note here as just written,
      // and weeks-old text would replace what the other devices wrote since.
      this.newSession();
      this.email = email;
      this.accessToken = tokens.access_token;
      this.refreshToken = tokens.refresh_token;
    } else {
      this.setIdentity(email, tokens.access_token, tokens.refresh_token, adk, {
        // Preserve local notes if any (they win/conflict-copy); otherwise adopt server.
        notesUpdatedAt: local.notesDoc ? this.d.now() : 0,
        // Prefer the account's settings on a fresh login.
        settingsUpdatedAt: 0,
      });
    }
    await this.loadKept();
  }

  /** End what belongs to the sign-in so far: timers, a running sync, answers still to come. */
  private newSession(): void {
    this.session++;
    this.pendingTheme = undefined;
    this.appliedNoteEdit = undefined;
    this.singleEdit = undefined;
    this.lastTapAt = -Infinity;
    this.tapDeadline = null;
    this.rateLimited = false;
    if (this.debounceTimer !== null) this.d.scheduler.clear(this.debounceTimer);
    this.debounceTimer = null;
    this.clearBackoff();
    this.backoffMs = 0;
    this.active = null;
    this.queued = false;
    this.savedCopies = [];
    this.uploadedChanges = -1;
    this.sessionSaved = false;
    this.signInExpired = false;
    this.keptRefused = false;
    this.nextRecovery = null;
    this.nextRecoveryUnsure = false;
    this.endPaymentWait();
  }

  async logout(): Promise<void> {
    this.resetSession();
    // Here and not in resetSession: that also runs when a start can't set another account's data
    // aside. The sign-in stays saved then, and so does its plan.
    this.d.plan.save(noPlan(this.d.now()));
    await this.d.persist.clear();
    this.emit();
  }

  /**
   * Web app: log out and leave nothing of this account behind in the browser.
   *
   * Removes only this account's data. What was set aside for other people who used this
   * browser stays theirs. Uploads what is waiting first; if something still isn't on the
   * server after that, nothing is erased and the answer is false. Ask the user then, and call
   * again with `evenIfNotUploaded`.
   */
  async logoutAndErase(evenIfNotUploaded = false): Promise<boolean> {
    if (!this.adk) return false;
    if (!evenIfNotUploaded && this.notUploaded) {
      await this.syncNow();
      if (!this.adk || this.notUploaded) return false;
    }
    const tag = ownerTagFromAdk(this.adk);
    const failed = await this.eraseWorkingData({ includeKeys: false, allAccounts: false }, (rec) => {
      const { [tag]: _mine, ...stash } = rec.stash;
      return withKept({ ...rec, tag: null, stash }, tag, []);
    });
    await this.logout();
    await this.refreshStashes();
    if (failed) throw failed;
    this.d.restart();
    return true;
  }

  /** Everything about the session in memory. Does not touch the saved one. */
  private resetSession(): void {
    this.newSession();
    if (this.adk) this.adk.fill(0);
    this.adk = null;
    this.email = null;
    this.accessToken = "";
    this.refreshToken = "";
    this.deviceId = "";
    this.state = emptySyncState();
    this.settingsUpdatedAt = 0;
    this.notesUpdatedAt = 0;
    this.notesTouched = false;
    this.tasksUpdatedAt = 0;
    this.snapshotTasksUpdatedAt = 0;
    this.habitsUpdatedAt = 0;
    this.snapshotHabitsUpdatedAt = 0;
    this.localOverride = null;
    // The owner record is deliberately NOT cleared: tasks/notes stay in the app after
    // sign-out, so the marker saying whose they are has to stay with them.
    this.status = "signed-out";
    this.lastError = null;
    this.recoveryKey = null;
    this.recoveryKeyIsRotation = false;
    this.hadNotesConflict = false;
    this.kept = [];
    // stashedOwners is deliberately NOT cleared: the set-aside data is still on disk and
    // still restorable, so the list has to survive sign-out the same way the marker does.
    this.dataSetAsideThisSession = false;
    this.dataSetAsideReason = null;
    this.forgetAccount();
  }

  /** What the server said about the account, back to "not asked yet". */
  private forgetAccount(): void {
    this.billingEnabled = false;
    this.syncEnabled = true;
    this.subscriptionStatus = "none";
    this.currentPeriodEnd = null;
    this.trialAvailable = true;
    this.hasPlan = null;
  }

  /** Is the plan that is remembered here another account's, or nobody's? */
  private othersPlan(adk: Uint8Array): boolean {
    const known = this.d.plan.load();
    return known !== null && known.account !== ownerTagFromAdk(adk);
  }

  // ---- the web app in several tabs ----

  /**
   * Is the session in memory still the saved one?
   *
   * Browser tabs share the saved session. A tab that keeps its own copy after "Log out" in
   * another one would sync on, save the session again and leave the account open for whoever
   * uses the browser next. So a tab looks before it uses or saves its session. If the saved one
   * is gone or belongs to someone else, this tab is done as well, and starts again from what is
   * saved now. The browser tells other tabs about the change, but a sleeping tab can miss that.
   *
   * `adopt` also takes over tokens another tab has renewed since.
   */
  private async stillSignedIn(adopt = false): Promise<boolean> {
    if (!this.d.persist.shared || !this.sessionSaved || !this.adk) return true;
    const session = this.session;
    const saved = await this.d.persist.load();
    if (session !== this.session) return false;
    if (saved?.adk === adkToBase64(this.adk)) {
      if (adopt) {
        this.accessToken = saved.accessToken;
        this.refreshToken = saved.refreshToken;
      }
      return true;
    }
    this.leaveSession();
    return false;
  }

  private leaveSession(): void {
    this.resetSession();
    this.emit();
    this.d.restart();
  }

  /** Another tab changed the saved session (`removed`: it logged out). */
  async savedSessionChanged(removed: boolean): Promise<void> {
    if (!this.d.persist.shared || this.signingIn) return;
    const saved = await this.d.persist.load();
    if (!this.adk) {
      // Signed in from another tab. What this tab still shows may belong to someone else by now.
      if (saved) this.d.restart();
      return;
    }
    if (removed && saved && saved.refreshToken === this.refreshToken && saved.adk === adkToBase64(this.adk)) {
      // This tab was just saving when the other one logged out, and put the session back.
      await this.d.persist.clear();
      this.leaveSession();
      return;
    }
    await this.stillSignedIn();
  }

  dismissRecoveryKey(): void {
    this.recoveryKey = null;
    this.recoveryKeyIsRotation = false;
    this.emit();
  }

  /** Debounced trigger; call on any local change. */
  scheduleSync(quick = false): void {
    if (this.status === "signed-out") return;
    // Local changes still belong to the scheduled retry if the server asked us to slow down.
    if (this.rateLimited && this.backoffHandle !== null) return;
    // A fresh local change resets any pending offline backoff cycle.
    this.clearBackoff();
    this.backoffMs = 0;
    if (this.debounceTimer !== null) this.d.scheduler.clear(this.debounceTimer);
    let delay = this.d.debounceMs;
    if (quick) {
      // Send a single tap promptly. Group a run of taps, with a deadline so that
      // checking off a long list still makes progress on the other screen.
      const now = this.d.now();
      this.tapDeadline ??= now + 1500;
      delay = Math.min(delay, now - this.lastTapAt < 650 ? 420 : 120, Math.max(0, this.tapDeadline - now));
      this.lastTapAt = now;
    }
    this.debounceTimer = this.d.scheduler.set(() => void this.flushPending(), delay);
  }

  /** Count a local change, and publish it when that makes something wait for an upload. */
  private localChange(quickKey?: typeof KEY_NOTES | typeof KEY_HABITS): void {
    const before = this.notUploaded;
    if (this.status === "idle" && this.changes === this.uploadedChanges) this.singleEdit = quickKey;
    else if (quickKey !== this.singleEdit) this.singleEdit = undefined;
    this.changes++;
    this.localOverride = null; // the app's state is live again: a user edit came from it
    if (this.notUploaded !== before) this.emit();
    this.scheduleSync(!!quickKey);
  }

  // Each clock moves forward on every change, also when the device's own clock stands still or
  // runs behind another device's: a change with the time of what it replaces doesn't count as
  // one, and the next sync would undo it.
  notifyTasksChanged(): void {
    this.tasksUpdatedAt = Math.max(this.d.now(), this.tasksUpdatedAt + 1);
    this.localChange();
  }
  /** A local habit change (add, tick, rename, delete). Mirrors notifyTasksChanged. */
  notifyHabitsChanged(): void {
    this.habitsUpdatedAt = Math.max(this.d.now(), this.habitsUpdatedAt + 1);
    this.localChange(KEY_HABITS);
  }

  /** An explicit edit of this synced note can look just like an interrupted download.
   * Save a short tag with the edit. A newer pull or a different session invalidates it. */
  private noteEditToken(): string | undefined {
    const { versions, notesBaseUpdatedAt, notesSeen, notesBefore } = this.state;
    if (!this.d.persist.shared || !this.adk || !this.deviceId || !notesSeen) return;
    return fingerprint(JSON.stringify([
      ownerTagFromAdk(this.adk), this.deviceId, versions[KEY_NOTES], notesBaseUpdatedAt, notesSeen, notesBefore,
    ]));
  }

  notifyNotesChanged(at: number, quick = false): NoteEdit | undefined {
    this.notesUpdatedAt = Math.max(at, this.notesUpdatedAt + 1);
    this.notesTouched = true;
    this.localChange(quick ? KEY_NOTES : undefined);
    if (this.appliedNoteEdit) return { base: this.appliedNoteEdit, at: this.notesUpdatedAt };
  }
  notifySettingsChanged(at: number, themeChanged = false): void {
    if (themeChanged) this.pendingTheme = "edited";
    else if (this.d.preserveRemoteTheme()) this.pendingTheme ??= "preserve";
    this.settingsUpdatedAt = Math.max(at, this.settingsUpdatedAt + 1);
    this.localChange();
  }

  /** Send pending changes before a phone suspends this page. The durable local save
   * is independent, since the browser can stop the network at any time. */
  flushPending(): Promise<void> {
    if (this.debounceTimer === null) return Promise.resolve();
    this.d.scheduler.clear(this.debounceTimer);
    this.debounceTimer = null;
    this.tapDeadline = null;
    return this.requestSync();
  }

  /** One read-only version check. A slow answer must never delay, overwrite or
   * report an error against a newer local sync, sign-in or pending edit. */
  async checkForUpdates(): Promise<void> {
    const session = this.session;
    const state = this.state;
    const idle = () =>
      this.session === session && this.state === state && this.status === "idle" && !!this.adk &&
      this.syncEnabled && !this.active && this.debounceTimer === null && this.backoffHandle === null &&
      this.uploadedChanges === this.changes;
    if (!idle() || this.checking === session) return;
    this.checking = session;
    try {
      if (!(await this.stillSignedIn(true)) || !idle()) return;
      const manifest = await this.d.api.getManifest(this.accessToken, 8_000);
      if (!idle() || !hasRemoteChanges(manifest, state)) return;
      return this.startSync(manifest);
    } catch (error) {
      if (!idle()) return;
      // Only the regular authenticated cycle renews a token and writes it to disk.
      if (error instanceof UnauthorizedError) return this.syncNow();
      this.syncFailed(error, session);
      if (session === this.session) this.emit();
    } finally {
      if (this.checking === session) this.checking = null;
    }
  }

  /** Sync now. The promise ends when the sync has, also when one was already running. */
  syncNow(): Promise<void> {
    this.singleEdit = undefined;
    return this.requestSync();
  }

  private requestSync(): Promise<void> {
    if (this.status === "signed-out" || !this.adk) return Promise.resolve();
    // Subscription inactive: writes are gated server-side, so don't hammer it — just
    // reflect the paused state. A focus/refreshAccount that flips syncEnabled re-enables.
    if (this.billingEnabled && !this.syncEnabled) {
      this.status = "paused";
      this.emit();
      return Promise.resolve();
    }
    if (this.active) {
      this.queued = true;
      return this.active;
    }
    return this.startSync();
  }

  private startSync(manifest?: ManifestEntry[]): Promise<void> {
    const run = this.runSync(manifest).finally(() => {
      if (this.active === run) this.active = null;
    });
    this.active = run;
    return run;
  }

  private async runSync(manifest?: ManifestEntry[]): Promise<void> {
    const session = this.session;
    // With an expired sign-in this is one more quiet try, not "Syncing…": the notice about it
    // and the log-in form would blink each time the window comes to the front.
    if (!this.signInExpired) this.status = "syncing";
    this.lastError = null;
    this.emit();
    try {
      do {
        this.queued = false;
        await this.runCycle(manifest);
        manifest = undefined;
      } while (this.queued && session === this.session);
      // Signed out, or someone else signed in meanwhile: this run has no say any more.
      if (session !== this.session) return;
      this.status = "idle";
      this.signInExpired = false;
      this.lastSyncedAt = this.d.now();
      this.backoffMs = 0;
      this.clearBackoff();
      // The server answers again. If it hasn't said anything about the plan for too long, or the
      // question at the start or the log-in got no answer, now is the time.
      if (this.hasPlan === null || planState(this.d.plan.load(), this.d.now()) === "expired") void this.refreshAccount();
    } catch (e) {
      this.syncFailed(e, session);
    } finally {
      if (session === this.session) this.emit();
    }
  }

  private syncFailed(e: unknown, session: number): void {
    if (session !== this.session || e instanceof SessionEnded) {
      return;
    } else if (e instanceof PaymentRequiredError) {
      // subscription lapsed mid-session: pause and re-confirm from /account/me
      this.syncEnabled = false;
      this.status = "paused";
      void this.refreshAccount();
    } else if (e instanceof UnauthorizedError) {
      this.expireSignIn();
    } else if (this.isTransient(e)) {
      // Network/5xx: keep the local app working and auto-retry with backoff.
      this.status = "error";
      this.lastError =
        e instanceof TypeError ? "Offline — retrying…" : "The sync server is busy. Retrying…";
      this.rateLimited = e instanceof ApiError && e.status === 429;
      if (this.rateLimited && this.debounceTimer !== null) {
        this.d.scheduler.clear(this.debounceTimer);
        this.debounceTimer = null;
        this.tapDeadline = null;
      }
      this.scheduleBackoff();
    } else {
      this.status = "error";
      this.lastError = messageFor(e, "Sync failed.");
    }
  }

  private expireSignIn(): void {
    this.status = "needs-relogin";
    this.signInExpired = true;
    this.lastError = null; // it isn't a wrong password; the screen says what to do
    this.endPaymentWait(); // no answer can come any more; logging in asks again
  }

  /** A failure worth auto-retrying: a network error, a 5xx, too many requests at once, or
   * another device that was faster every time. (401/402 are terminal and handled before this is
   * reached.) */
  private isTransient(e: unknown): boolean {
    return (
      e instanceof TypeError ||
      e instanceof SyncBusyError ||
      (e instanceof ApiError && (e.status >= 500 || e.status === 429))
    );
  }

  private scheduleBackoff(): void {
    if (this.status === "signed-out" || !this.adk) return;
    this.clearBackoff();
    this.backoffMs =
      this.backoffMs === 0 ? this.backoffBaseMs : Math.min(this.backoffMs * 2, this.backoffCapMs);
    this.backoffHandle = this.d.scheduler.set(() => {
      this.backoffHandle = null;
      void this.syncNow();
    }, this.backoffMs);
  }

  private clearBackoff(): void {
    if (this.backoffHandle !== null) {
      this.d.scheduler.clear(this.backoffHandle);
      this.backoffHandle = null;
    }
  }

  /** Connectivity returned: cancel any pending backoff and sync now. */
  onOnline(): void {
    if (this.status === "signed-out") return;
    this.clearBackoff();
    this.backoffMs = 0;
    void this.syncNow();
  }

  /** Fetch subscription status from the server (non-fatal on failure). The only place that
   * remembers the plan: without an answer, what was remembered stays. */
  async refreshAccount(timeoutMs?: number): Promise<void> {
    if (!this.email || !(await this.stillSignedIn(true))) return;
    try {
      const session = this.session;
      const acct = await this.authedCall((token) => this.d.api.getAccount(token, timeoutMs));
      this.checkSession(session);
      this.billingEnabled = acct.billing_enabled;
      this.syncEnabled = acct.sync_enabled;
      this.subscriptionStatus = acct.subscription_status;
      this.currentPeriodEnd = acct.current_period_end
        ? Date.parse(acct.current_period_end)
        : null;
      this.trialAvailable = acct.trial_available !== false;
      this.hasPlan = planActive({ syncEnabled: acct.sync_enabled, subscriptionStatus: acct.subscription_status });
      if (this.adk) {
        this.d.plan.save({ account: ownerTagFromAdk(this.adk), active: this.hasPlan, checkedAt: this.d.now() });
      }
      if (this.hasPlan) this.endPaymentWait();
      if (this.signInExpired) {
        // It works again, for example because another tab logged in.
        this.signInExpired = false;
        this.status = "idle";
      }
      this.emit();
    } catch (e) {
      if (e instanceof SessionEnded) return;
      if (e instanceof UnauthorizedError) {
        this.expireSignIn();
        this.emit();
      } else {
        console.error("Focusbox: couldn't refresh subscription status.", e);
      }
    }
  }

  /** Create a Stripe Checkout session. Returns the address for the UI to open, already checked:
   * open exactly this string. From here on the payment is looked for (waitForPayment); call
   * cancelPaymentWait when the page couldn't be opened. */
  async startCheckout(plan: Plan): Promise<string> {
    try {
      const { url } = await this.authedCall((token) => this.d.api.createCheckout(token, plan));
      const address = this.stripeAddress(url, "checkout");
      this.waitForPayment();
      return address;
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "already_subscribed") throw e;
      await this.refreshAccount();
      throw new AccountError("already_subscribed", "You already have a subscription.");
    }
  }

  /**
   * Ask for the account every few seconds until it has the plan. The payment happens in a browser,
   * and someone who paid should find the app open without having to press anything. It goes on
   * while the window is hidden, because that is where it is during a payment.
   */
  waitForPayment(): void {
    if (!this.adk || this.hasPlan) return;
    this.paymentWait = "waiting";
    this.paymentUntil = this.d.now() + PAYMENT_WAIT_MS;
    this.nextPaymentCheck();
    this.emit();
  }

  /** One round of that, also behind "Check again". */
  async checkPayment(): Promise<void> {
    const session = this.session;
    await this.refreshAccount(PAYMENT_ANSWER_MS); // errors stay inside: then this was just a round
    if (session !== this.session) return;
    if (this.hasPlan) return this.syncNow(); // it stood still without the plan
    if (this.paymentWait !== "waiting") return;
    if (this.d.now() < this.paymentUntil) this.nextPaymentCheck();
    else {
      this.endPaymentWait();
      this.paymentWait = "over";
      this.emit();
    }
  }

  cancelPaymentWait(): void {
    this.endPaymentWait();
    this.emit();
  }

  private nextPaymentCheck(): void {
    if (this.paymentTimer !== null) this.d.scheduler.clear(this.paymentTimer);
    this.paymentTimer = this.d.scheduler.set(() => {
      this.paymentTimer = null;
      void this.checkPayment();
    }, PAYMENT_CHECK_MS);
  }

  private endPaymentWait(): void {
    if (this.paymentTimer !== null) this.d.scheduler.clear(this.paymentTimer);
    this.paymentTimer = null;
    this.paymentWait = null;
  }

  /** Create a Stripe Customer Portal session. Same promise as startCheckout. */
  async openPortal(): Promise<string> {
    const { url } = await this.authedCall((token) => this.d.api.createPortal(token));
    return this.stripeAddress(url, "portal");
  }

  private stripeAddress(url: unknown, kind: "checkout" | "portal"): string {
    const checked = checkedStripeUrl(url, kind);
    if (checked) return checked;
    throw new AccountError("bad_address", "That payment page isn't Stripe's, so Focusbox didn't open it.");
  }

  /**
   * Delete the cloud account (server purges blobs + cancels the subscription), then sign
   * out. Local tasks/notes are untouched — logout() clears only the sync identity.
   *
   * They stay reachable afterwards, which is the part that used to be untrue in practice:
   * logout() leaves `owner.tag` pointing at the now-deleted account, so the next account
   * created here is a tag mismatch and the data is set aside. It is now listed and
   * restorable (see StashedOwner) instead of vanishing.
   *
   * `alsoEraseLocal` is for the other intent — "remove me from this machine entirely" —
   * and wipes the working data plus every stash, and every other copy the app saved here.
   * `includeKeys` also removes the saved Todoist, Claude, Google and iCloud sign-ins.
   *
   * Rejects with an AccountError "erase_incomplete" when the account is gone but something on
   * this device could not be removed.
   */
  async deleteAccount(alsoEraseLocal = false, includeKeys = alsoEraseLocal): Promise<void> {
    await this.authedCall((t) => this.d.api.deleteAccount(t));
    const failed = alsoEraseLocal
      ? await this.eraseWorkingData({ includeKeys, allAccounts: true }, () => ({ tag: null, stash: {} }))
      : null;
    await this.logout();
    await this.refreshStashes();
    if (failed) throw failed;
    if (alsoEraseLocal) this.d.restart();
  }

  /**
   * Replace this account's recovery key with a fresh one (M3).
   *
   * The recovery key is a standalone account-takeover credential: it yields the raw ADK
   * and, through `recover/complete`, a password reset that locks the real owner out. It
   * was also permanently un-rotatable — the reset path writes only the password-side
   * material, so a leaked key stayed valid forever and the only terminating remedy was
   * deleting the account. This re-wraps the SAME ADK under new recovery bytes, so the old
   * key stops opening anything and no blob has to be re-encrypted.
   *
   * In two steps, so that no lost connection can leave the user without a working key. This
   * one only makes the new key and shows it (`snapshot().newRecoveryKey`); nothing changes yet.
   */
  prepareRecoveryKey(): void {
    const adk = this.adkForUse();
    if (!adk) throw new Error("locked");
    if (this.nextRecoveryUnsure) return; // that one may be the working key by now: keep showing it
    this.nextRecovery = regenerateRecoveryKey(adk);
    this.emit();
  }

  /**
   * Step two: make the shown key the working one. Needs the current password.
   *
   * Rejects with an AccountError. After "no_answer" either key can be the working one, and
   * `snapshot().newRecoveryKeyUnsure` is true: tell the user to keep both, and call this again.
   * It sends the same key again, so it doesn't matter whether the first try arrived.
   */
  async activateRecoveryKey(password: string): Promise<void> {
    const next = this.nextRecovery;
    if (!next || !this.email) throw new Error("no new recovery key");
    const { auth_hash } = startLogin(this.email, password);
    try {
      await this.authedCall((t) =>
        this.d.api.rotateRecovery(t, {
          auth_hash,
          recovery_wrapped_adk: next.recovery_wrapped_adk,
          recovery_auth_hash: next.recovery_auth_hash,
        }),
      );
    } catch (e) {
      if (e instanceof SessionEnded || e instanceof UnauthorizedError) throw e;
      if (!saidNo(e)) {
        this.nextRecoveryUnsure = true;
        this.emit();
        throw new AccountError(
          "no_answer",
          "The connection dropped, so either key may be the working one. Keep both and try again.",
        );
      }
      if (e.code === "wrong_password") throw new AccountError("wrong_password", "That password is incorrect.");
      if (e.status === 429) throw new AccountError("too_many_tries", "Too many tries. Wait a minute and try again.");
      throw new AccountError("not_done", "Couldn't replace the recovery key. Please try again.");
    }
    this.nextRecovery = null;
    this.nextRecoveryUnsure = false;
    this.emit();
  }

  /** Drop a prepared key. The old one goes on working, unless an attempt got no answer: then
   * the prepared key stays, because it may be the only working one. */
  cancelRecoveryKey(): void {
    if (this.nextRecoveryUnsure) return;
    this.nextRecovery = null;
    this.emit();
  }

  // ---- data set aside for other accounts that used this install (M1) ----

  /** Re-read the owner record and republish the stash list to the UI. Non-fatal. */
  private async refreshStashes(): Promise<void> {
    try {
      const rec = normalizeOwnerRecord(await this.d.owner.load());
      this.stashedOwners = rec ? describeStash(rec.stash) : [];
    } catch (e) {
      console.error("Focusbox: couldn't read set-aside data.", e);
      this.stashedOwners = [];
    }
    this.emit();
  }

  /**
   * Bring a set-aside account's tasks and notes back as the working data.
   *
   * This is a deliberate, user-initiated move ACROSS accounts — after it runs, the
   * restored data belongs to whoever is signed in now and will sync to their cloud. That
   * is the point (the common case is one person who deleted their account and made a new
   * one), but it is why the UI has to say so plainly rather than calling it "undo".
   *
   * The data currently in the app is not thrown away: it goes into the stash. That makes it
   * reversible in the same one click only while signed out. In an account the restored tasks
   * and habits sync, and swapping back merges them in again from the server.
   */
  async restoreStash(tag: string): Promise<void> {
    return this.inTurn(() => this.doRestoreStash(tag));
  }

  private async doRestoreStash(tag: string): Promise<void> {
    const rec = normalizeOwnerRecord(await this.d.owner.load());
    const entry = rec?.stash[tag];
    if (!rec || !entry) return;
    const now = this.d.now();
    const current = this.localOverride ?? this.d.getLocal();
    const stash = { ...rec.stash };
    // A damaged note is not brought back, so its entry has to stay.
    if (usableDoc(entry.notesDoc) === entry.notesDoc) delete stash[tag];
    // Park what is on screen right now under whoever currently owns it, so nothing is lost
    // either way. After "Log out and erase" nobody does, and what was written since then gets a
    // key of its own: under a shared one, a second restore would overwrite the first.
    const hasData = current.tasks.length > 0 || current.notesDoc !== null || (current.habits ?? []).length > 0;
    const owner = rec.tag ?? (hasData ? `${UNKNOWN_OWNER_TAG}:${now}` : null);
    if (owner !== null) {
      stash[owner] = {
        tasks: current.tasks,
        notesDoc: current.notesDoc,
        habits: current.habits ?? [],
        savedAt: now,
      };
    }
    await this.d.owner.save({ ...rec, stash: trimStash(stash, MAX_STASHED_OWNERS) });

    const restored: LocalSnapshot = {
      tasks: entry.tasks,
      notesDoc: usableDoc(entry.notesDoc),
      habits: entry.habits ?? [], // records from before habits synced have none
      settings: current.settings, // device-level; not part of the stash
    };
    // Treat the restored data as authoritative for the next cycle: onMerged is an async
    // setState in the app, so a getLocal() read before it flushes would still return the
    // data we just parked and push THAT instead.
    this.changes++;
    this.singleEdit = undefined;
    this.localOverride = restored;
    // Stamp both clocks forward so the restore wins LWW against the server's current copy
    // rather than being silently overwritten by it. What protects the note being displaced
    // is the stash entry parked just above — NOT a conflict copy: resolveNotes only emits
    // one when BOTH sides changed since the synced baseline, and in the steady state
    // notesBaseUpdatedAt already equals the remote's updated_at, so remoteChanged is false
    // and no copy is written.
    this.tasksUpdatedAt = Math.max(now, this.tasksUpdatedAt + 1);
    this.habitsUpdatedAt = Math.max(now, this.habitsUpdatedAt + 1);
    this.notesUpdatedAt = Math.max(now, this.notesUpdatedAt + 1);
    this.dataSetAsideThisSession = false;
    this.dataSetAsideReason = null;
    this.d.onMerged(restored);
    await this.refreshStashes();
    this.scheduleSync();
  }

  /** Permanently drop a set-aside account's data. */
  async discardStash(tag: string): Promise<void> {
    await this.inTurn(async () => {
      const rec = normalizeOwnerRecord(await this.d.owner.load());
      if (!rec || !rec.stash[tag]) return;
      const stash = { ...rec.stash };
      delete stash[tag];
      await this.d.owner.save({ ...rec, stash });
    });
    await this.refreshStashes();
  }

  private ownerWork: Promise<unknown> = Promise.resolve();

  /** Changes to the owner record one after another: each reads it, changes it and writes it
   * back, and a backup kept during a sync must not vanish because of a click in Settings. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.ownerWork.then(work);
    this.ownerWork = run.catch(() => {});
    return run;
  }

  /**
   * Empty the app and remove every copy it saved on this device. `owner` says what is left of
   * the owner record: everything goes when an account is deleted, only this account's part when
   * someone logs out of a shared browser. Habits are emptied like tasks (no tombstones: there
   * is nothing to sync to).
   *
   * Returns the error to show when something could not be removed, instead of throwing it: the
   * sign-out has to go on either way.
   */
  private async eraseWorkingData(
    what: { includeKeys: boolean; allAccounts: boolean },
    owner: (rec: OwnerRecord) => OwnerRecord,
  ): Promise<AccountError | null> {
    const settings = (this.localOverride ?? this.d.getLocal()).settings;
    // Signed out in memory first: a sync that is running, or that starts when the window gets
    // the focus, would bring the data back.
    this.resetSession();
    let complete = true;
    const attempt = (work: () => Promise<void>) =>
      work().catch((e: unknown) => {
        console.error("Focusbox: couldn't erase everything on this device.", e);
        complete = false;
      });
    await attempt(async () => {
      this.d.onMerged({ tasks: [], notesDoc: null, habits: [], settings });
      await this.d.eraseDevice(what);
    });
    // The owner last, and only when the data is really gone: whatever is left of it is still
    // this account's, and must not look like nobody's to the next person who signs in.
    await attempt(() =>
      this.inTurn(async () => {
        const rec = normalizeOwnerRecord(await this.d.owner.load()) ?? emptyOwnerRecord();
        await this.d.owner.save(complete ? owner(rec) : { ...owner(rec), tag: rec.tag });
      }),
    );
    return complete
      ? null
      : new AccountError("erase_incomplete", "Some of your data on this device couldn't be erased.");
  }

  // ---- notes conflict copies (P3b) ----

  async listConflicts(): Promise<ConflictMeta[]> {
    if (!this.email) return [];
    // Someone is looking at the list, and may have made room for the ones kept here.
    this.keptRefused = false;
    await this.uploadKept();
    const kept = this.kept.map((k) => ({
      key: KEPT_PREFIX + k.id,
      updatedAt: k.updated_at,
      onThisDevice: true,
    }));
    try {
      const stored = await this.authedCall((t) => listConflictsFn(this.d.api, t));
      return [...kept, ...stored].sort((a, b) => b.updatedAt - a.updatedAt);
    } catch (e) {
      if (kept.length) return kept; // these can be read without a connection
      throw e;
    }
  }

  private keptContent(key: string): ConflictContent | null {
    const k = this.kept.find((n) => KEPT_PREFIX + n.id === key);
    return k ? conflictContent(key, k) : null;
  }

  async getConflict(key: string): Promise<ConflictContent> {
    const kept = this.keptContent(key);
    if (kept) return kept;
    const adk = this.adkForUse();
    if (!adk) throw new Error("locked");
    return this.authedCall((t) => getConflictFn(this.d.api, t, adk, key));
  }

  async discardConflict(key: string): Promise<void> {
    if (this.keptContent(key)) return this.dropKept(key.slice(KEPT_PREFIX.length));
    await this.authedCall((t) => discardConflictFn(this.d.api, t, key));
    this.keptRefused = false;
    await this.uploadKept(); // there is room for one now
  }

  /** Restore a conflict copy as the current note (backing up the current note first).
   * Applies the restored doc into the app and pushes it as the new current note. */
  async restoreConflict(key: string): Promise<void> {
    const adk = this.adkForUse();
    if (!adk) throw new Error("locked");
    const session = this.session;
    const tag = ownerTagFromAdk(adk);
    const now = this.d.now();
    const current: NotesValue = {
      doc: (this.localOverride ?? this.d.getLocal()).notesDoc,
      updated_at: this.notesUpdatedAt,
    };
    const kept = this.keptContent(key) ?? undefined;
    const { notes } = await this.authedCall((t) =>
      restoreConflictFn({
        api: this.d.api,
        token: t,
        adk,
        key,
        current,
        now,
        kept,
        keepCopy: (note) => this.keepLocally(tag, note),
      }),
    );
    this.notesUpdatedAt = notes.updated_at;
    // A restore replaces the note outside the merge path, so a sign-in swap's authoritative
    // copy is now stale: keeping it would push the pre-restore doc under the restored
    // doc's timestamp on the next cycle and silently undo the restore. This path already
    // treats the app as the source of truth for everything else (it re-reads getLocal
    // below), so drop the override rather than trying to patch it.
    this.localOverride = null;
    // Into the app before the push: the backup it came from is gone from the server already,
    // so with a push that fails this would be the only place that still has it.
    const local = this.d.getLocal();
    this.d.onMerged({
      tasks: local.tasks,
      notesDoc: notes.doc,
      habits: local.habits,
      settings: local.settings,
    });
    if (kept) await this.dropKept(key.slice(KEPT_PREFIX.length));
    // Push the restored doc AUTHORITATIVELY — do NOT rely on a follow-up syncNow reading
    // getLocal(), because onMerged is an async setState in the app that may not have
    // flushed yet (so getLocal() would still return the OLD note and overwrite the
    // server with it). pushNotes uses the explicit restored value instead.
    let pushed = false;
    try {
      pushed = await this.pushNotes(notes);
    } catch (e) {
      if (e instanceof SessionEnded) throw e;
      console.warn("Focusbox: the restored note isn't uploaded yet.", e);
    }
    this.checkSession(session);
    if (!pushed) this.localChange(); // restored here; the next sync uploads it like an edit
    await this.persistIdentity();
  }

  // ---- backups the server had no room for ----

  private async loadKept(): Promise<void> {
    if (!this.adk) return;
    const tag = ownerTagFromAdk(this.adk);
    try {
      this.kept = normalizeOwnerRecord(await this.d.owner.load())?.kept?.[tag] ?? [];
    } catch (e) {
      console.error("Focusbox: couldn't read the backups kept on this device.", e);
    }
  }

  /** Rewrite one account's list of kept backups. Saved when it resolves. */
  private changeKept(tag: string, change: (list: KeptNote[]) => KeptNote[]): Promise<void> {
    return this.inTurn(async () => {
      const rec = normalizeOwnerRecord(await this.d.owner.load()) ?? emptyOwnerRecord();
      const list = change(rec.kept?.[tag] ?? []);
      await this.d.owner.save(withKept(rec, tag, list));
      if (this.adk && ownerTagFromAdk(this.adk) === tag) {
        this.kept = list;
        this.emit();
      }
    });
  }

  private keepLocally(tag: string, note: NotesValue): Promise<void> {
    return this.changeKept(tag, (list) =>
      list.some((k) => sameDoc(k, note))
        ? list
        : [...list, { id: newNotesConflictKey().split(":")[1], doc: note.doc, updated_at: note.updated_at }],
    );
  }

  private async dropKept(id: string): Promise<void> {
    if (this.adk) await this.changeKept(ownerTagFromAdk(this.adk), (list) => list.filter((k) => k.id !== id));
  }

  /** Try to move kept backups to the server. Never fails: they are safe where they are. */
  private async uploadKept(): Promise<void> {
    const adk = this.adkForUse();
    if (!adk || !this.kept.length || this.keptRefused || this.uploadingKept) return;
    if (this.billingEnabled && !this.syncEnabled) return;
    this.uploadingKept = true;
    try {
      for (const note of this.kept) {
        await this.authedCall((t) => pushConflictCopy(this.d.api, t, adk, note));
        await this.dropKept(note.id);
      }
    } catch (e) {
      if (isRefusedCopy(e)) this.keptRefused = true;
    } finally {
      this.uploadingKept = false;
    }
  }

  /**
   * Save a note as a backup copy, next to the ones a conflict makes. For a synced note that
   * arrives while the user is typing in an older one: what they type next replaces it.
   *
   * Resolves once the note is safe, on this device or on the server; the upload may follow
   * later. Rejects only when neither worked. Does nothing when signed out.
   */
  async keepNotesCopy(doc: Record<string, unknown> | null, updatedAt: number): Promise<void> {
    const adk = this.adkForUse();
    if (!adk || !doc) return;
    const note: NotesValue = { doc, updated_at: updatedAt };
    try {
      await this.keepLocally(ownerTagFromAdk(adk), note);
    } catch (e) {
      console.error("Focusbox: couldn't keep a notes backup on this device, uploading it instead.", e);
      await this.authedCall((t) => pushConflictCopy(this.d.api, t, adk, note));
    }
    this.hadNotesConflict = true;
    this.emit();
    await this.uploadKept();
  }

  /** Browser tabs share one saved note and one sync state: did another tab upload this note? */
  private async uploadedByATab(doc: NotesValue["doc"]): Promise<boolean> {
    return (await this.d.persist.load())?.state?.notesSeen === docFingerprint(doc);
  }

  /** Browser tabs: is this tab's account still the one signed in, and the owner of what is stored?
   * The working data changes hands before the new session is saved, so both have to match. */
  async ownsStoredData(): Promise<boolean> {
    if (!this.adk || !(await this.stillSignedIn()) || !this.adk) return false;
    const tag = ownerTagFromAdk(this.adk);
    return normalizeOwnerRecord(await this.d.owner.load())?.tag === tag;
  }

  /** This tab now shows a note that another tab saved. It counts as typed here, because the other
   * tab may be closed before it can upload it. */
  async tookOtherTabsNote(doc: NotesValue["doc"]): Promise<void> {
    if (!(await this.stillSignedIn())) return; // someone else's by now, and this tab starts again
    // With today's date a note that is on the server already would win over newer ones.
    if (!(await this.uploadedByATab(doc))) this.notifyNotesChanged(this.d.now());
  }

  /** This tab is about to save over a note from another tab that it never showed. */
  async keepOverwrittenNote(doc: Record<string, unknown>): Promise<void> {
    if (!(await this.stillSignedIn())) return;
    // Also when the other tab uploaded it. The saved sync state is that tab's then, and after a
    // restart the note saved here would look like an edit of it and replace it without a copy.
    if (docFingerprint(doc) === this.state.notesSeen) return;
    await this.keepNotesCopy(doc, this.d.now());
    this.savedCopies.push({ doc, updated_at: this.d.now() }); // safe now: the next sync doesn't copy it again
  }

  /** Push a specific notes value to KEY_NOTES authoritatively (independent of getLocal()).
   * A concurrent-writer 409 is left for the next normal sync to reconcile via LWW; the answer
   * is false then. */
  private async pushNotes(note: NotesValue): Promise<boolean> {
    const adk = this.adkForUse();
    if (!adk) return false;
    const base = this.state.versions[KEY_NOTES] ?? 0;
    const from = nextNotesFrom(this.state);
    const { ciphertext, nonce } = encryptBlob(JSON.stringify(ownNotesValue(note, from)), adk, KEY_NOTES);
    try {
      const res = await this.authedCall((t) =>
        this.d.api.pushBlob(t, {
          key: KEY_NOTES,
          ciphertext,
          nonce,
          base_version: base,
        }),
      );
      // The next sync checks the version it finds; only a normal answer is worth remembering.
      if (res.version === base + 1) this.state.versions[KEY_NOTES] = res.version;
      this.state.notesBaseUpdatedAt = note.updated_at;
      this.state.notesFrom = from;
      this.state.notesMine = true;
      this.state.notesSeen = docFingerprint(note.doc);
      this.state.notesBefore = undefined;
      return true;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      return false;
    }
  }

  /** TEST-ONLY: encrypt + push a notes conflict copy with this session's ADK so tests
   * can exercise the restore/discard path against the in-memory backend. */
  async seedConflictForTest(value: {
    doc: Record<string, unknown> | null;
    updated_at: number;
  }): Promise<string> {
    // Hard-disabled in production builds — it can't be reached from the app (not on the
    // useSync controller surface), and this guard keeps it out of the shipped behavior.
    if ((import.meta as { env?: { PROD?: boolean } }).env?.PROD) {
      throw new Error("seedConflictForTest is test-only");
    }
    const adk = this.adkForUse();
    if (!adk) throw new Error("locked");
    const key = newNotesConflictKey();
    const { ciphertext, nonce } = encryptBlob(JSON.stringify(value), adk, key);
    await this.authedCall((t) =>
      this.d.api.pushBlob(t, { key, ciphertext, nonce, base_version: 0 }),
    );
    return key;
  }

  // ---- internals ----

  /**
   * A private copy of the ADK for one operation.
   *
   * logout() zeroes the manager's buffer in place. Anything that captured the shared
   * reference and then awaited — a sync cycle makes six-plus round trips — would find its
   * key silently turned into 32 zero bytes mid-flight, and `encryptBlob` would seal the
   * next push under that zero key. The blob is well-formed and the server accepts it (the
   * access token is still valid; logout is client-side), so the account's tasks/notes
   * ciphertext is replaced by something no device can ever decrypt. Copying is cheap and
   * removes the race entirely; zeroing still does its (modest) job for the manager's own
   * copy, which is the only one left once persist.clear() has run.
   */
  private adkForUse(): Uint8Array | null {
    return this.adk ? new Uint8Array(this.adk) : null;
  }

  private buildLocalData(): LocalData {
    const s = this.localOverride ?? this.d.getLocal();
    // Freeze the tasks clock alongside this snapshot so applyResult can tell whether a
    // task edit landed after the snapshot but before the cycle applied its result.
    this.snapshotTasksUpdatedAt = this.tasksUpdatedAt;
    this.snapshotHabitsUpdatedAt = this.habitsUpdatedAt;
    // Another device's note must not take the words away that are being typed right now: they
    // stay, and the other text becomes the backup copy (resolveNotes keeps the older side).
    if (s.editingNotes && this.notesTouched && this.notesUpdatedAt > (this.state.notesBaseUpdatedAt ?? 0)) {
      this.notesUpdatedAt = Math.max(this.notesUpdatedAt, this.d.now());
    }
    return {
      tasks: s.tasks,
      notes: { doc: s.notesDoc, updated_at: this.notesUpdatedAt },
      settings: { ...s.settings, updated_at: this.settingsUpdatedAt },
      habits: s.habits ?? [],
    };
  }

  private checkSession(session: number): void {
    if (session !== this.session) throw new SessionEnded();
  }

  /** Wait for an answer, and drop it when its sign-in ended in the meantime. */
  private async answer<T>(session: number, p: Promise<T>): Promise<T> {
    try {
      return await p;
    } finally {
      this.checkSession(session); // replaces a result as well as an error
    }
  }

  /** Run an authenticated call, refreshing the access token once on a 401 and retrying.
   * A second 401 (or a failed refresh) bubbles up as UnauthorizedError -> needs-relogin. */
  private async authedCall<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const session = this.session;
    try {
      return await this.answer(session, fn(this.accessToken));
    } catch (e) {
      if (!(e instanceof UnauthorizedError) || !this.refreshToken) throw e;
      const next = await this.answer(session, this.d.api.refresh(this.refreshToken)).catch((e2: unknown) => {
        if (e2 instanceof UnauthorizedError) {
          this.expireSignIn();
          this.emit();
        }
        throw e2;
      });
      if (typeof next?.access_token !== "string" || !next.access_token) {
        throw new TypeError("the answer had no token in it");
      }
      this.accessToken = next.access_token;
      // Good for another 30 days from now, so an app that is in use never runs out. Older
      // servers don't send one; then the one we have goes on.
      if (typeof next.refresh_token === "string" && next.refresh_token) this.refreshToken = next.refresh_token;
      await this.persistBestEffort(); // new token is in-memory; resume-only on disk
      this.checkSession(session);
      return await this.answer(session, fn(next.access_token));
    }
  }

  private async runCycle(manifest?: ManifestEntry[]): Promise<void> {
    if (!(await this.stillSignedIn(true))) throw new SessionEnded();
    const adk = this.adkForUse();
    if (!adk) throw new SessionEnded();
    const tag = ownerTagFromAdk(adk);
    let taken = 0; // the changes this run takes along
    let sent!: LocalData;
    let kept = false;
    const res = await this.authedCall((token) => {
      sent = this.buildLocalData();
      taken = this.changes;
      // Only an idle pull can skip unchanged keys. Re-authentication or an edit
      // while checking the saved session needs a fresh, complete cycle.
      const poll = taken === this.uploadedChanges ? manifest : undefined;
      manifest = undefined;
      const editedKey = this.singleEdit;
      this.singleEdit = undefined; // a retry must check everything
      return syncOnce({
        api: this.d.api,
        manifest: poll,
        preserveRemoteTheme: this.pendingTheme ? this.pendingTheme === "preserve" : this.d.preserveRemoteTheme(),
        editedKey,
        token,
        adk,
        local: sent,
        state: this.state,
        now: this.d.now(),
        keepCopy: async (note) => {
          await this.keepLocally(tag, note);
          this.keptRefused = true; // it was refused a moment ago
          kept = true;
        },
        saved: this.savedCopies,
      });
    });
    this.savedCopies = [];
    if (kept) this.hadNotesConflict = true;
    await this.applyResult(res, sent);
    this.uploadedChanges = taken;
    await this.uploadKept();
  }

  /** `sent` is the data this sync started with. */
  private async applyResult(
    res: { local: LocalData; state: SyncState; conflicts: string[] },
    sent: LocalData,
  ): Promise<void> {
    const session = this.session;
    const before = this.state;
    this.state = res.state;
    // Every change moves these clocks, so a clock that isn't where this sync left it means a
    // change since. Comparing with the merged time instead would miss a change on a device
    // whose clock runs behind.
    let settingsStale = this.settingsUpdatedAt !== sent.settings.updated_at;
    let notesStale = this.notesUpdatedAt !== sent.notes.updated_at;
    const settingsAt = (this.settingsUpdatedAt = Math.max(
      this.settingsUpdatedAt,
      res.local.settings.updated_at + (settingsStale ? 1 : 0),
    ));
    const notesAt = (this.notesUpdatedAt = Math.max(
      this.notesUpdatedAt,
      res.local.notes.updated_at + (notesStale ? 1 : 0),
    ));
    if (res.conflicts.length) this.hadNotesConflict = true;
    // The user went on typing in the old note while a different one arrived, so what is on
    // screen is not based on it. Leave the baseline where it was: the next sync then sees two
    // versions and keeps a copy of the other one, instead of quietly replacing it.
    const otherNote = !sameDoc(res.local.notes, sent.notes);
    const keepBaseline = () => {
      this.state = { versions: this.state.versions, ...notesBaseline(before) };
    };
    if (notesStale && otherNote) keepBaseline();
    // Persist the sync metadata (versions + baselines) durably BEFORE advancing the
    // UI/local data. If the write fails it propagates to syncNow() and surfaces as a
    // sync error, instead of the UI getting ahead of a baseline that never saved.
    try {
      await this.persistIdentity();
    } catch (error) {
      // We have seen these server versions but the user is still editing the old
      // screen. An unseen note must count as a competing edit on the next try.
      if (session === this.session) {
        if (otherNote) keepBaseline();
        if (!notesStale && this.notesUpdatedAt === notesAt) this.notesUpdatedAt = sent.notes.updated_at;
        if (!settingsStale && this.settingsUpdatedAt === settingsAt) this.settingsUpdatedAt = sent.settings.updated_at;
      }
      throw error;
    }
    this.checkSession(session);
    // From here to onMerged() nothing waits, so no change can slip in between. These checks
    // used to come before the save above, and a change made during it was undone.
    //
    // A settings/notes change can land DURING a cycle whose local snapshot was already
    // frozen (e.g. the user toggles the theme while a sync is in flight). The completing
    // cycle merged from the OLD snapshot, so its result is stale for that blob: applying
    // it would revert the user's change AND roll the semantic clock backwards. Detect the
    // staleness, keep the newer timestamp, and leave that blob's UI value alone (the local
    // value the user just set stays authoritative; the already-scheduled re-sync pushes it).
    settingsStale ||= this.settingsUpdatedAt !== settingsAt;
    if (!settingsStale) this.pendingTheme = undefined;
    const typedDuringSave = this.notesUpdatedAt !== notesAt;
    const saveAgain = typedDuringSave && !notesStale && otherNote;
    if (saveAgain) keepBaseline();
    notesStale ||= typedDuringSave;
    // A task add/delete/edit that landed during this cycle (after its snapshot froze)
    // makes the merged task list stale: applying it would revert the edit (the reported
    // "add disappears / delete comes back" bug). Keep the current local list instead; the
    // change already scheduled a re-sync that reconciles it against the server.
    const tasksStale = this.snapshotTasksUpdatedAt < this.tasksUpdatedAt;
    // Same for a habit tick/rename/add/delete made during the cycle.
    const habitsStale = this.snapshotHabitsUpdatedAt < this.habitsUpdatedAt;
    // While a sign-in swap is in force the app's own state may still hold the PREVIOUS
    // owner's tasks/notes (onMerged hasn't flushed), so the staleness fallback must not
    // read it back — that read is exactly how the other account's data would return. The
    // override is what counts then, also for data restored while this sync was running.
    const cur =
      settingsStale || notesStale || tasksStale || habitsStale
        ? (this.localOverride ?? this.d.getLocal())
        : null;
    const merged: MergedSnapshot = {
      tasks: tasksStale && cur ? cur.tasks : res.local.tasks,
      notesDoc: notesStale && cur ? cur.notesDoc : res.local.notes.doc,
      habits: habitsStale && cur ? cur.habits : res.local.habits,
      settings:
        settingsStale && cur
          ? cur.settings
          : {
              theme: res.local.settings.theme,
              accent: res.local.settings.accent,
              spotifyEnabled: res.local.settings.spotifyEnabled,
              showTasks: res.local.settings.showTasks,
              menubarTimer: res.local.settings.menubarTimer,
              // Older clients push a settings blob without this key; if such a blob
              // wins LWW the field arrives undefined, so fall back to the default.
              chime: res.local.settings.chime ?? false,
              chimeSound: res.local.settings.chimeSound ?? "bell",
            },
    };
    // Keep the override in step with what the app was just handed, so a follow-up cycle
    // still has an authoritative view instead of falling back to a possibly-unflushed read.
    if (this.localOverride !== null) this.localOverride = { ...merged };
    this.d.onMerged(merged);
    if (!notesStale) this.appliedNoteEdit = this.noteEditToken();
    // This time the state first: the note on this device still is the old one, and what was typed
    // in it must not be stored next to a state that says it was based on the other note.
    if (saveAgain) await this.persistBestEffort(false);
  }

  /** A resumed session's account owns the local data by construction (it has been the
   * signed-in account all along), so just claim it. This also backfills the marker on
   * installs that predate it — without the backfill their data would still read as
   * "unowned" and the next account to sign in would adopt it. Non-fatal: a failed write
   * is retried on the next sign-in, and never blocks resuming. */
  private async claimResumedSession(): Promise<void> {
    if (!this.adk) return;
    const tag = ownerTagFromAdk(this.adk);
    let rec: OwnerRecord;
    try {
      rec = normalizeOwnerRecord(await this.d.owner.load()) ?? emptyOwnerRecord();
      if (rec.tag === tag) return;
      // "Unknown" with this account's own data in the stash is an account switch that was cut
      // short (see claimLocalData): what is in the app may be the other person's by then.
      if (rec.tag === null || (rec.tag === UNKNOWN_OWNER_TAG && !rec.stash[tag])) {
        await this.d.owner.save({ ...rec, tag });
        return;
      }
    } catch (e) {
      console.error("Focusbox: couldn't record which account owns the local data.", e);
      return;
    }
    // The data here is, or may be, someone else's: a browser tab left open put this session
    // back after they had signed in, for example. Relabelling it would upload their notes to this account.
    const local = await this.claimLocalData(this.adk);
    this.notesUpdatedAt = local.notesDoc ? this.d.now() : 0;
    this.settingsUpdatedAt = 0;
    this.state = { ...emptySyncState(), versions: this.state.versions };
  }

  /**
   * Decide who the local tasks/notes/habits belong to, before this account syncs.
   *
   * logout() leaves tasks and notes in the app on purpose, so at sign-in time they may
   * belong to a *different* account. Adopting them would push one person's private data
   * into another person's cloud blobs and overwrite their note (keeping it only as a
   * conflict copy), so on a mismatch the departing account's data is set aside verbatim —
   * never deleted, it may be unsynced and irreplaceable — and this account starts from its
   * own copy (whatever was stashed here last time) or from empty, letting the first sync
   * cycle fill it in from the server.
   *
   * Returns the working data this account actually starts with.
   */
  private claimLocalData(adk: Uint8Array): Promise<LocalSnapshot> {
    return this.inTurn(() => this.doClaimLocalData(adk));
  }

  private async doClaimLocalData(adk: Uint8Array): Promise<LocalSnapshot> {
    const tag = ownerTagFromAdk(adk);
    this.unfinishedClaim = null;
    const rec = normalizeOwnerRecord(await this.d.owner.load()) ?? emptyOwnerRecord();
    const local = this.d.getLocal();

    // Unowned (fresh install) or the same account signing back in: adopt the local data,
    // exactly as before.
    if (rec.tag === null || rec.tag === tag) {
      this.localOverride = null;
      this.dataSetAsideThisSession = false;
      this.dataSetAsideReason = null;
      await this.d.owner.save({ ...rec, tag });
      return local;
    }

    // Read this account's own stashed copy BEFORE trimming, so restoring it always wins
    // over the size cap.
    const mine = rec.stash[tag] ?? null;
    const stash = trimStash(
      {
        ...rec.stash,
        [rec.tag]: {
          tasks: local.tasks,
          notesDoc: local.notesDoc,
          habits: local.habits ?? [],
          savedAt: this.d.now(),
        },
      },
      MAX_STASHED_OWNERS,
    );
    const mySnapshot: LocalSnapshot = {
      tasks: mine?.tasks ?? [],
      notesDoc: usableDoc(mine?.notesDoc ?? null),
      habits: mine?.habits ?? [],
      settings: local.settings, // device-level; the account's own settings win on sign-in
    };
    // The record and the data itself are saved separately, and the app can be closed (or, in
    // a browser, another tab can read them) in between. So: first both people's data goes into
    // the stash and what is in the app is marked as nobody's, then the app's data changes, and
    // only then does it get its new owner. At no moment does the record name the wrong person.
    // If the first write fails the sign-in fails, rather than syncing with an ownership record
    // the disk doesn't agree with.
    await this.d.owner.save({
      ...rec,
      tag: UNKNOWN_OWNER_TAG,
      stash: mine ? { ...stash, [tag]: mine } : stash,
    });
    this.localOverride = mySnapshot;
    // The app is about to look empty (or to change under the user). Say so — silently
    // swapping the working data is what made this indistinguishable from data loss.
    this.dataSetAsideThisSession =
      local.tasks.length > 0 || local.notesDoc !== null || (local.habits ?? []).length > 0;
    this.dataSetAsideReason = rec.tag === UNKNOWN_OWNER_TAG ? "unknown" : "other-account";
    this.d.onMerged(mySnapshot);
    if (!(await this.d.flushLocal())) {
      // What is stored still is the other person's data, so it stays marked as nobody's. With an
      // entry of its own in the stash (an empty one for a new account), the next start sees a
      // switch that was cut short and finishes it, instead of taking that data for this account's.
      const own = mine ?? { tasks: [], notesDoc: null, habits: [], savedAt: this.d.now() };
      await this.d.owner.save({ ...rec, tag: UNKNOWN_OWNER_TAG, stash: { ...stash, [tag]: own } });
      this.unfinishedClaim = tag;
      return mySnapshot;
    }
    // It's the working data again now, not a stash entry (unless its note is damaged and is
    // still only there).
    if (mySnapshot.notesDoc === (mine?.notesDoc ?? null)) delete stash[tag];
    await this.d.owner.save({ ...rec, tag, stash });
    this.stashedOwners = describeStash(stash);
    return mySnapshot;
  }

  /** The save that failed during an account switch has worked since: what is stored is this
   * account's data now, and the record may say so. */
  private async finishClaim(session: number): Promise<void> {
    const tag = this.unfinishedClaim;
    if (!tag || !this.adk || ownerTagFromAdk(this.adk) !== tag) return;
    await this.inTurn(async () => {
      const rec = normalizeOwnerRecord(await this.d.owner.load());
      this.checkSession(session);
      const own = rec?.stash[tag];
      if (rec?.tag === UNKNOWN_OWNER_TAG && own) {
        const { [tag]: _working, ...others } = rec.stash;
        // As above: a damaged note is still only in the stash, so that entry stays.
        const stash = usableDoc(own.notesDoc) === own.notesDoc ? others : rec.stash;
        await this.d.owner.save({ ...rec, tag, stash });
        this.stashedOwners = describeStash(stash);
      }
      this.unfinishedClaim = null;
    });
  }

  private setIdentity(
    email: string,
    access: string,
    refresh: string,
    adk: Uint8Array,
    times: { notesUpdatedAt: number; settingsUpdatedAt: number },
  ): void {
    this.newSession();
    // Someone else can sign in on an expired sign-in, without a log-out in between. What the
    // server said about the account before doesn't count for this one.
    this.forgetAccount();
    if (this.othersPlan(adk)) this.d.plan.save(noPlan(this.d.now()));
    this.email = email;
    this.accessToken = access;
    this.refreshToken = refresh;
    this.adk = adk;
    if (!this.deviceId) this.deviceId = this.d.persist.newDeviceId();
    this.state = emptySyncState();
    this.notesUpdatedAt = times.notesUpdatedAt;
    this.settingsUpdatedAt = times.settingsUpdatedAt;
    this.tasksUpdatedAt = 0;
    this.snapshotTasksUpdatedAt = 0;
    this.habitsUpdatedAt = 0;
    this.snapshotHabitsUpdatedAt = 0;
  }

  /** Persist for cross-launch resume, tolerating failure. Used where the in-memory
   * session is already usable for this run (signup/login/token-refresh); a persistent
   * disk problem will still surface on the next sync cycle via persistIdentity(). */
  private async persistBestEffort(noteFirst = true): Promise<void> {
    try {
      await this.persistIdentity(noteFirst);
    } catch (e) {
      console.error("Focusbox: could not save session locally (will retry on next sync).", e);
    }
  }

  private async persistIdentity(noteFirst = true): Promise<void> {
    if (!this.email || !this.adk) return;
    // The note first. If the app is closed in between, or the note can't be saved, a sync state
    // that is ahead of it makes the old note look newly typed at the next start, and it would
    // replace the newer text on every device.
    const session = this.session;
    const { state, notesUpdatedAt } = this; // typing during the save below is not in it yet
    const noteSaved = !noteFirst || (await this.d.flushLocal());
    this.checkSession(session);
    if (!(await this.stillSignedIn())) throw new SessionEnded();
    if (noteFirst && noteSaved) await this.finishClaim(session);
    await this.d.persist.save({
      email: this.email,
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
      adk: adkToBase64(this.adk),
      deviceId: this.deviceId,
      state: noteSaved ? state : unknownNotes(state),
      settingsUpdatedAt: this.settingsUpdatedAt,
      notesUpdatedAt: noteSaved ? notesUpdatedAt : 0,
    });
    this.sessionSaved = true;
  }

  private emit(): void {
    this.d.onChange();
  }
}
