import { useEffect, useRef, useState } from "react";
import { usesPhoneTheme } from "../lib/theme";
import { initCrypto } from "../lib/crypto";
import { createHttpApi, type FetchImpl } from "../lib/api";
import { SYNC_API_URL } from "../lib/config";
import { eraseDevice } from "../lib/eraseDevice";
import { checkPassword } from "../lib/passwordPolicy";
import { flushHabits, stopSavingHabits } from "../lib/habitsStore";
import { flushState, isTauri, stopSaving, type NoteEdit } from "../lib/store";
import { clearSync, loadSync, newDeviceId, saveSync, SYNC_LS_KEY, syncUnreadable } from "../lib/syncStore";
import { loadOwner, saveOwner } from "../lib/syncOwner";
import { K_PLAN, loadPlan, savePlan } from "../lib/plan";
import { billingReturn } from "../lib/billingReturn";
import {
  SyncManager,
  type ConflictContent,
  type ConflictMeta,
  type LocalSnapshot,
  type MergedSnapshot,
  type Plan,
  type SyncSnapshot,
} from "../lib/syncManager";

/** The Tauri http plugin's fetch (Rust-side, no CORS) when in the app; global fetch otherwise. */
async function resolveFetch(): Promise<FetchImpl> {
  if (isTauri) {
    // In the packaged app we MUST use the capability-scoped Tauri http plugin. We do NOT
    // fall back to the webview's global fetch here — that path is unconstrained by the
    // http:* allow-list (CSP is null), so a fallback would defeat the transport scoping.
    // If the import fails (corrupt bundle), let it throw so sync simply doesn't start.
    const mod = await import("@tauri-apps/plugin-http");
    return mod.fetch as FetchImpl;
  }
  return fetch;
}

/** Back to "no answer yet". Every window reads the plan again on a storage event; the browser only
 * sends those to the other ones, so this window gets its own. */
function forgetPlan(): void {
  try {
    localStorage.removeItem(K_PLAN);
  } catch {
    return; // no storage, so nothing was remembered
  }
  window.dispatchEvent(new StorageEvent("storage", { key: K_PLAN }));
}

/** The last gate for a new password, whichever button or key led here. Logging in is never
 * gated: accounts with an older, shorter password must still get in. */
function requireGoodPassword(password: string, email: string): void {
  const verdict = checkPassword(password, email);
  if (!verdict.acceptable) throw new Error(verdict.message ?? "Choose a password.");
}

export interface SyncController extends SyncSnapshot {
  ready: boolean;
  canAutoReload: () => boolean;
  signup: (email: string, password: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  recover: (email: string, recoveryKey: string, newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  /** See SyncManager.logoutAndErase. Web app only: the window reloads when it worked. */
  logoutAndErase: (evenIfNotUploaded?: boolean) => Promise<boolean>;
  syncNow: () => void;
  dismissRecoveryKey: () => void;
  notifyTasksChanged: () => void;
  notifyHabitsChanged: () => void;
  notifyNotesChanged: (at: number, quick?: boolean) => NoteEdit | undefined;
  notifySettingsChanged: (at: number, themeChanged?: boolean) => void;
  /** Returns the address of the payment page. Use buyPlan (lib/payment.ts), which also opens it. */
  startCheckout: (plan: Plan) => Promise<string>;
  /** See SyncManager.checkPayment: "Check again", also without a payment page. */
  checkPayment: () => Promise<void>;
  cancelPaymentWait: () => void;
  openPortal: () => Promise<string>;
  listConflicts: () => Promise<ConflictMeta[]>;
  getConflict: (key: string) => Promise<ConflictContent>;
  restoreConflict: (key: string) => Promise<void>;
  discardConflict: (key: string) => Promise<void>;
  /** See SyncManager.keepNotesCopy. */
  keepNotesCopy: (doc: Record<string, unknown> | null, updatedAt: number) => Promise<void>;
  /** See SyncManager.ownsStoredData. */
  ownsStoredData: () => Promise<boolean>;
  /** See SyncManager.tookOtherTabsNote. */
  tookOtherTabsNote: (doc: Record<string, unknown> | null) => Promise<void>;
  /** See SyncManager.keepOverwrittenNote. */
  keepOverwrittenNote: (doc: Record<string, unknown>) => Promise<void>;
  deleteAccount: (alsoEraseLocal?: boolean, includeKeys?: boolean) => Promise<void>;
  restoreStash: (tag: string) => Promise<void>;
  discardStash: (tag: string) => Promise<void>;
  /** Replacing the recovery key: make and show, then confirm with the password. */
  prepareRecoveryKey: () => void;
  activateRecoveryKey: (password: string) => Promise<void>;
  cancelRecoveryKey: () => void;
}

const SIGNED_OUT: SyncSnapshot = {
  status: "signed-out",
  email: null,
  lastSyncedAt: null,
  lastError: null,
  recoveryKey: null,
  recoveryKeyIsRotation: false,
  newRecoveryKey: null,
  newRecoveryKeyUnsure: false,
  signInExpired: false,
  notUploaded: false,
  keptNotes: 0,
  hadNotesConflict: false,
  stashedOwners: [],
  dataSetAsideThisSession: false,
  dataSetAsideReason: null,
  billingEnabled: false,
  syncEnabled: true,
  subscriptionStatus: "none",
  currentPeriodEnd: null,
  trialAvailable: true,
  hasPlan: null,
  paymentWait: null,
};

/**
 * Wires the SyncManager to React. `getLocal` reads the app's current state; `onMerged`
 * applies a merged result back into the app. Both are kept in refs so the manager is
 * constructed once and never sees a stale closure.
 */
export function useSync(args: {
  /** Hold off constructing the manager until the app's local state has hydrated,
   * so the first sync merges against real local data (not the empty initial state). */
  enabled: boolean;
  getLocal: () => LocalSnapshot;
  onMerged: (m: MergedSnapshot) => void;
}): SyncController {
  const [snap, setSnap] = useState<SyncSnapshot>(SIGNED_OUT);
  const [ready, setReady] = useState(false);
  const mgrRef = useRef<SyncManager | null>(null);
  const getLocalRef = useRef(args.getLocal);
  const onMergedRef = useRef(args.onMerged);
  getLocalRef.current = args.getLocal;
  onMergedRef.current = args.onMerged;

  useEffect(() => {
    if (!args.enabled) return;
    let alive = true;
    void (async () => {
      try {
        await initCrypto();
        const fetchImpl = await resolveFetch();
        if (!alive) return;
        const api = createHttpApi(SYNC_API_URL, fetchImpl);
        const mgr = new SyncManager({
          api,
          now: () => Date.now(),
          preserveRemoteTheme: usesPhoneTheme,
          persist: { load: loadSync, unreadable: syncUnreadable, save: saveSync, clear: clearSync, newDeviceId, shared: !isTauri },
          owner: { load: loadOwner, save: saveOwner },
          plan: { load: loadPlan, save: savePlan, forget: forgetPlan },
          getLocal: () => getLocalRef.current(),
          onMerged: (m) => onMergedRef.current(m),
          flushLocal: async () => !(await Promise.all([flushState(), flushHabits()])).includes(false),
          eraseDevice,
          // A plain reload, not reloadApp(): that one saves what is still waiting first, and
          // what this window holds may belong to an account that is gone from here by now.
          restart: () => {
            stopSaving();
            stopSavingHabits();
            window.location.reload();
          },
          onChange: () => {
            if (alive) {
              // init emits after restoring local ownership and note metadata, before
              // waiting for the network. A first tap can safely use that baseline.
              setReady(true);
              setSnap(mgr.snapshot());
            }
          },
        });
        mgrRef.current = mgr;
        await mgr.init(); // resume a persisted session + initial sync
        // Back from the payment page in the browser version: the page was left for it, so the
        // waiting starts here. Stripe's message to the server can be a little later than this.
        if (alive && billingReturn() === "success") mgr.waitForPayment();
      } catch (e) {
        // Crypto/transport unavailable (e.g. corrupt bundle): leave sync off rather
        // than starting it on an unsafe path. The rest of the app works offline.
        if (alive) setReady(true); // Local editing still works without cloud sync.
        console.error("Focusbox: cloud sync unavailable.", e);
      }
    })();

    const onFocus = () => {
      const m = mgrRef.current;
      if (!m) return;
      // Re-check the subscription (e.g. just returned from Stripe Checkout/Portal),
      // then sync.
      void m.refreshAccount().then(() => m.syncNow());
    };
    const onOnline = () => mgrRef.current?.onOnline();
    // Fires in every other tab of the web app, never in the one that made the change. A null
    // key means the whole storage was cleared.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== SYNC_LS_KEY && e.key !== null) return;
      void mgrRef.current?.savedSessionChanged(e.newValue === null);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("storage", onStorage);
    };
  }, [args.enabled]);

  // Keep open windows up to date even when focus never changes. The version list
  // is small. At two seconds, two devices share half the server's request budget.
  useEffect(() => {
    if (!args.enabled || !snap.email) return;
    const poll = () => {
      if (!document.hidden && navigator.onLine) void mgrRef.current?.checkForUpdates();
    };
    const flush = () => void mgrRef.current?.flushPending();
    const visibility = () => document.hidden ? flush() : poll();
    const timer = window.setInterval(poll, 2_000);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [args.enabled, snap.email]);


  return {
    ...snap,
    ready,
    canAutoReload: () => mgrRef.current?.canAutoReload() ?? true,
    signup: async (e, p) => {
      requireGoodPassword(p, e);
      await mgrRef.current?.signup(e, p);
    },
    login: (e, p) => mgrRef.current?.login(e, p) ?? Promise.resolve(),
    recover: async (e, k, p) => {
      requireGoodPassword(p, e);
      await mgrRef.current?.recover(e, k, p);
    },
    logout: () => mgrRef.current?.logout() ?? Promise.resolve(),
    logoutAndErase: (force) => mgrRef.current?.logoutAndErase(force) ?? Promise.resolve(false),
    syncNow: () => void mgrRef.current?.syncNow(),
    dismissRecoveryKey: () => mgrRef.current?.dismissRecoveryKey(),
    notifyTasksChanged: () => mgrRef.current?.notifyTasksChanged(),
    notifyHabitsChanged: () => mgrRef.current?.notifyHabitsChanged(),
    notifyNotesChanged: (at, quick) => mgrRef.current?.notifyNotesChanged(at, quick),
    notifySettingsChanged: (at, themeChanged) => mgrRef.current?.notifySettingsChanged(at, themeChanged),
    startCheckout: (plan) =>
      mgrRef.current?.startCheckout(plan) ?? Promise.reject(new Error("sync not ready")),
    checkPayment: () => mgrRef.current?.checkPayment() ?? Promise.resolve(),
    cancelPaymentWait: () => mgrRef.current?.cancelPaymentWait(),
    openPortal: () =>
      mgrRef.current?.openPortal() ?? Promise.reject(new Error("sync not ready")),
    listConflicts: () => mgrRef.current?.listConflicts() ?? Promise.resolve([]),
    getConflict: (key) =>
      mgrRef.current?.getConflict(key) ?? Promise.reject(new Error("sync not ready")),
    restoreConflict: (key) => mgrRef.current?.restoreConflict(key) ?? Promise.resolve(),
    discardConflict: (key) => mgrRef.current?.discardConflict(key) ?? Promise.resolve(),
    keepNotesCopy: (doc, at) => mgrRef.current?.keepNotesCopy(doc, at) ?? Promise.resolve(),
    ownsStoredData: () => mgrRef.current?.ownsStoredData() ?? Promise.resolve(false),
    tookOtherTabsNote: (doc) => mgrRef.current?.tookOtherTabsNote(doc) ?? Promise.resolve(),
    keepOverwrittenNote: (doc) => mgrRef.current?.keepOverwrittenNote(doc) ?? Promise.resolve(),
    deleteAccount: (alsoEraseLocal, includeKeys) =>
      mgrRef.current?.deleteAccount(alsoEraseLocal, includeKeys) ?? Promise.resolve(),
    restoreStash: (tag) => mgrRef.current?.restoreStash(tag) ?? Promise.resolve(),
    discardStash: (tag) => mgrRef.current?.discardStash(tag) ?? Promise.resolve(),
    prepareRecoveryKey: () => mgrRef.current?.prepareRecoveryKey(),
    activateRecoveryKey: (password) =>
      mgrRef.current?.activateRecoveryKey(password) ?? Promise.reject(new Error("sync not ready")),
    cancelRecoveryKey: () => mgrRef.current?.cancelRecoveryKey(),
  };
}
