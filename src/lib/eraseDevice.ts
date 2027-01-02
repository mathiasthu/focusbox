// Remove what this app saved on this device, for "Log out and erase" (web) and "Also erase my
// data" (delete account). Emptying the lists alone left copies behind: the day's tasks and note
// lines of the new look, cached Todoist titles and rankings, the habits backup, and on the Mac
// the focus guard's log with task titles and visited sites.
//
// Preferences (theme, sizes, switches) stay; they say nothing about what someone worked on. The
// saved session and the owner record belong to SyncManager, which clears them itself.
import { flushHabits } from "./habitsStore";
import { eraseNotesAside, flushState, isTauri, storeRemove } from "./store";

/** Everything in browser storage that can hold a task, a note line, a habit or a site name. Notes
 * set aside on the recovery screen are not in it: another account's may be among them, so
 * eraseNotesAside picks. */
export const ERASED_LOCAL_KEYS = [
  "focusbox-state",
  "focusbox-habits",
  "focusbox-habits-backup",
  "focusbox-dot-day",
  "focusbox-today-cache-v3",
  "focusbox-today-three",
  "focusbox-today-steps",
  "focusbox-today-skipped",
  "focusbox-today-step-sync",
  "focusbox-today-notes-plan",
  "focusbox-task-topic-cache",
  "focusbox-guard-always-allow",
  "focusbox-guard-projects",
  "focusbox-today-first",
  "focusbox-calendar-target", // a calendar's id is often someone's email address
  "focusbox-plan-turn", // or the next start says the connections are kept, right after erasing them
  "focusbox-today-todoist",
];

/** The same for the desktop store (focusbox.json). */
export const ERASED_STORE_KEYS = ["tasks", "notesDoc", "habits", "habitsBackup", "focusGuardAllow"];

const SETTLE_MS = 100;

/**
 * Call after the app was handed empty lists. Resolves when everything is gone and rejects when
 * something could not be removed. The window must be started again afterwards: several parts
 * keep their own copy in memory and would write it back at the next change.
 *
 * `allAccounts`: also what belongs to other accounts that were used here. Deleting the account
 * means "remove everything from this computer"; logging out only takes what is yours.
 */
export async function eraseDevice(opts: { includeKeys: boolean; allAccounts: boolean }): Promise<void> {
  // The app writes a little when its lists become empty (a save, crossed-off lines). Let that
  // happen first, so it is removed as well.
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  await Promise.all([flushState(), flushHabits()]);
  const failed: unknown[] = [];
  await eraseNotesAside(opts.allAccounts).catch((e: unknown) => failed.push(e));
  for (const key of ERASED_LOCAL_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      failed.push(e);
    }
  }
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    for (const step of [
      () => storeRemove(...ERASED_STORE_KEYS),
      () => invoke("erase_device_data", { includeKeys: opts.includeKeys }),
    ]) {
      await step().catch((e: unknown) => failed.push(e));
    }
  }
  if (failed.length) throw new Error(`could not erase everything: ${failed.map(String).join("; ")}`);
}

/**
 * "Clear" in the focus stats: empties the focus guard's log on this computer. The same command
 * also drops parked tasks that never reached Todoist, so the button says so when there are any.
 */
export async function clearFocusStats(): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("erase_device_data", { includeKeys: false });
}
