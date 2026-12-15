// When to look for an app update, and when the "available" popup may show. Pure, so it is
// unit-tested; App.tsx drives it with a one-minute tick plus the window coming to the front.
//
// - Check on launch, then every 30 minutes while the app runs, again after the Mac (or PC)
//   wakes from sleep, and when the window comes to the front if the last check is more
//   than 5 minutes old. Timers don't fire while the machine sleeps, so a tick that arrives
//   much later than expected means it slept: that's the wake signal, on every platform,
//   with no native hook. Settings also has "Check for updates" for right now.
// - The popup never restarts anything by itself, and never interrupts a timer: while one is
//   running (or paused mid-session) it waits until the timer is reset or finishes.
// - "Later" hides it for 4 hours, or until a newer version than the one dismissed is found.

export const CHECK_EVERY_MS = 30 * 60 * 1000;
export const TICK_MS = 60_000;
/** A tick this late means the machine was asleep in between. */
export const WAKE_GAP_MS = 3 * TICK_MS;
/** Bringing the window to the front checks again once the last check is this old. */
export const FOCUS_GAP_MS = 5 * 60 * 1000;
/** How long "Later" keeps the popup away for the same version. */
export const LATER_MS = 4 * 60 * 60 * 1000;

export type CheckReason = "launch" | "interval" | "wake";

/**
 * Why to check now, or null for "not yet". `lastCheckAt` null = never checked this run;
 * `lastTickAt` = when the previous tick ran (null on the first tick).
 */
export function checkReason(now: number, lastCheckAt: number | null, lastTickAt: number | null): CheckReason | null {
  if (lastCheckAt === null) return "launch";
  if (lastTickAt !== null && now - lastTickAt >= WAKE_GAP_MS) return "wake";
  if (now - lastCheckAt >= CHECK_EVERY_MS) return "interval";
  return null;
}

/** The window just came to the front: check again only if the last check is old enough. */
export function focusCheckDue(now: number, lastCheckAt: number | null): boolean {
  return lastCheckAt === null || now - lastCheckAt >= FOCUS_GAP_MS;
}

/** A focus session in progress (running, or paused part-way) must not be interrupted. */
export function timerBusy(timerStatus: string): boolean {
  return timerStatus === "focusing" || timerStatus === "paused";
}

export interface ReadyUpdate {
  version: string;
  /** When a check last found it downloaded and ready (ms). A new object on every such check. */
  foundAt: number;
}

/** "Later" was pressed for this version at this time (ms). */
export interface LaterChoice {
  version: string;
  at: number;
}

/**
 * Show "Focusbox <version> is available" now? Only once it is downloaded, not while a timer
 * is busy, and not within 4 hours of "Later" for that same version.
 */
export function showUpdatePopup(
  ready: ReadyUpdate | null,
  later: LaterChoice | null,
  timerStatus: string,
  now: number,
): boolean {
  if (!ready) return false;
  if (timerBusy(timerStatus)) return false;
  if (later && later.version === ready.version && now - later.at < LATER_MS) return false;
  return true;
}
