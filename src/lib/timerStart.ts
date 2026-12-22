// "Start this task" while the timer may already be doing something. Until 0.2.62 the button did
// nothing when a clock was still running, for example the one of a task that had just been
// finished.

/** What to do with the clock:
 *  start: it is idle, or on hold without a task: begin a block (or go on).
 *  restart: it ran out, begin a new block.
 *  attach: it runs without a task, so put the task on it and leave the time alone.
 *  switch: it belongs to another task, so begin a new block in its place.
 *  none: it already runs on this task. */
export type TaskStart = "start" | "restart" | "attach" | "switch" | "none";

/** `onLine`: the clock belongs to an unfinished focus line in the notes. */
export function planTaskStart(timerStatus: string, activeId: string | null, taskId: string, onLine = false): TaskStart {
  if (timerStatus === "time's up") return "restart";
  if (timerStatus !== "focusing" && timerStatus !== "paused") return "start";
  if (activeId === taskId) return timerStatus === "focusing" ? "none" : "start";
  if (activeId !== null || onLine) return "switch";
  return timerStatus === "focusing" ? "attach" : "start";
}

/** The clock of a task that is being finished. The Done waits a few seconds for Undo, so the
 *  clock holds first and is cleared only once the task is really closed. */
export type DoneClock = "hold" | "resume" | "clear" | "leave";

export function clockAfterDone(s: {
  timerStatus: string;
  activeId: string | null;
  /** The task whose Done waits for Undo. */
  pendingId: string | null;
  /** The task this rule put on hold earlier. */
  heldId: string | null;
  /** Tasks whose Done is on its way to Todoist (without the pending one). */
  closingIds: string[];
}): DoneClock {
  const { timerStatus, activeId, pendingId, heldId, closingIds } = s;
  if (heldId === null) {
    // On hold already counts too: Pause, then Done is a natural order.
    const busy = timerStatus === "focusing" || timerStatus === "paused";
    return busy && pendingId !== null && pendingId === activeId ? "hold" : "leave";
  }
  if (pendingId === heldId) return "leave";
  if (closingIds.includes(heldId) || activeId === null) return "clear";
  // Undo: the same task is back. Another task on the clock by now: not this rule's business.
  return activeId === heldId && timerStatus === "paused" ? "resume" : "leave";
}
