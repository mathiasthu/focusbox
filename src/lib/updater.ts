// Auto-update (desktop app only). App.tsx calls checkAndDownload() on launch, every 4 hours
// and after the machine wakes (updateSchedule.ts). A newer, signed build is downloaded
// quietly in the background; only then does the app show "Focusbox <version> is available".
// Nothing is installed or restarted until the user taps "Update and restart". No-ops in the
// browser (the plugins only exist inside the Tauri shell).
import type { Update } from "@tauri-apps/plugin-updater";
import { flushHabits } from "./habitsStore";
import { flushState } from "./store";

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** True inside the desktop app, where updates exist ("Check for updates" in Settings). */
export const updatesSupported = (): boolean => isTauri;

export interface UpdateInfo {
  version: string;
  notes?: string;
}

// The downloaded update, waiting for "Update and restart". Kept across checks: a later check that
// finds the same version reuses it instead of downloading again.
let ready: Update | null = null;
let inFlight: Promise<UpdateInfo | null> | null = null;

const infoOf = (u: Update): UpdateInfo => ({ version: u.version, notes: u.body || undefined });

/**
 * Look for a newer version and download it if there is one. Resolves to the version that is
 * downloaded and ready to install, or null. Never throws: offline, GitHub down or a bad
 * download just means "nothing ready" this time (an already downloaded update stays ready).
 */
export function checkAndDownload(): Promise<UpdateInfo | null> {
  if (!isTauri) return Promise.resolve(null);
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();
      if (!update) return ready ? infoOf(ready) : null;
      if (ready && ready.version === update.version) {
        void update.close().catch(() => {});
        return infoOf(ready);
      }
      await update.download();
      const previous = ready;
      ready = update;
      if (previous) void previous.close().catch(() => {});
      return infoOf(update);
    } catch (e) {
      console.error("Focusbox: update check failed.", e);
      return ready ? infoOf(ready) : null;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * Install the downloaded update and start the new version. On Windows the installer takes
 * over here: it closes Focusbox, installs and starts the new version itself. On macOS the
 * bundle is replaced, then app_relaunch (relaunch.rs) starts the new copy through
 * LaunchServices and quits this one.
 *
 * What was typed or synced in the last half second is saved first, and once more after the
 * install, which can take a while on macOS. A save that fails doesn't stop the update.
 */
export async function restartToApply(): Promise<void> {
  if (!ready) return;
  await Promise.all([flushState(), flushHabits()]);
  await ready.install();
  await Promise.all([flushState(), flushHabits()]);
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("app_relaunch");
}
