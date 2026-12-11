// When to look for an app update, and when the "ready" popup may show. Pure, so it is
// unit-tested; App.tsx drives it with a one-minute tick.
//
// - Check on launch, then every 4 hours while the app runs, and again after the Mac (or PC)
//   wakes from sleep. Timers don't fire while the machine sleeps, so a tick that arrives
//   much later than expected means it slept: that's the wake signal, on every platform,
//   with no native hook.
// - The popup never restarts anything by itself, and never interrupts a timer: while one is
//   running (or paused mid-session) it waits until the timer is reset or finishes.
// - "Later" hides it until the next check that still finds the update, or until quit.

export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
export const TICK_MS = 60_000;
/** A tick this late means the machine was asleep in between. */
export const WAKE_GAP_MS = 3 * TICK_MS;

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

/** A focus session in progress (running, or paused part-way) must not be interrupted. */
export function timerBusy(timerStatus: string): boolean {
  return timerStatus === "focusing" || timerStatus === "paused";
}

export interface ReadyUpdate {
  version: string;
  /** Number of the check that (last) found it ready. Grows with every check that finds it. */
  foundAtCheck: number;
}

/**
 * Show "Focusbox <version> is ready" now? Only once it is downloaded, not while a timer is
 * busy, and not after "Later" until a newer check has found it again.
 */
export function showUpdatePopup(ready: ReadyUpdate | null, laterAtCheck: number | null, timerStatus: string): boolean {
  if (!ready) return false;
  if (timerBusy(timerStatus)) return false;
  if (laterAtCheck !== null && laterAtCheck >= ready.foundAtCheck) return false;
  return true;
}
