import { isTauri, storeGet, storeRemove, storeSet } from "./store";
import { emptySyncState, type SyncState } from "./sync";

/**
 * Everything needed to resume sync after a relaunch without re-entering the password.
 * The ADK (base64) is stored locally on purpose — see the note in crypto.ts: local
 * data is already plaintext on disk, and this never leaves the device, so server-side
 * zero-knowledge is unaffected.
 */
export interface SyncPersist {
  email: string;
  accessToken: string;
  refreshToken: string;
  adk: string; // base64
  deviceId: string;
  state: SyncState;
  settingsUpdatedAt: number;
  notesUpdatedAt: number;
}

const STORE_KEY = "sync"; // Tauri plugin-store key (in focusbox.json)
/** Browser fallback. Tabs watch this key to log out together (useSync). */
export const SYNC_LS_KEY = "focusbox-sync";

/** The last read of the saved sign-in failed, so "nothing there" says nothing about being signed out. */
let unreadable = false;
export const syncUnreadable = () => unreadable;

export async function loadSync(): Promise<SyncPersist | null> {
  unreadable = false;
  try {
    if (isTauri) {
      return (await storeGet<SyncPersist>(STORE_KEY)) ?? null;
    }
    const raw = localStorage.getItem(SYNC_LS_KEY);
    return raw ? (JSON.parse(raw) as SyncPersist) : null;
  } catch (err) {
    console.error("Focusbox: failed to load sync identity.", err);
    unreadable = true;
    return null;
  }
}

export async function saveSync(p: SyncPersist): Promise<void> {
  // Deliberately does NOT swallow errors: a failed write must be visible to the
  // caller so a sync isn't reported as durable when the on-disk state wasn't saved.
  if (isTauri) {
    await storeSet({ [STORE_KEY]: p });
    return;
  }
  localStorage.setItem(SYNC_LS_KEY, JSON.stringify(p));
}

export async function clearSync(): Promise<void> {
  try {
    if (isTauri) {
      await storeRemove(STORE_KEY);
      return;
    }
    localStorage.removeItem(SYNC_LS_KEY);
  } catch (err) {
    console.error("Focusbox: failed to clear sync identity.", err);
  }
}

/** A stable per-device id. Device-LOCAL only: it is no longer attached to pushes or
 * embedded in conflict-copy keys, because a stable UUID on every write let the server
 * assemble a per-device activity timeline out of plaintext metadata. */
export function newDeviceId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function freshState(): SyncState {
  return emptySyncState();
}
