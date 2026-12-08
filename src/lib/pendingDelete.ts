// A delete that can still be undone. Habit tombstones are final in sync (mergeHabits: a
// deleted habit never comes back), so the tombstone must NOT be written when the user
// clicks Delete. Instead the habit is hidden locally and this controller waits `delayMs`:
// undo() cancels it, and when the time is up (or flush() is called, e.g. because the page
// is hiding) `commit(id)` runs once and the real delete is written. Pure logic, no DOM and
// no React, so it is testable with fake timers; useHabitDelete.ts wires it into App.

export const UNDO_DELAY_MS = 5000;

export interface PendingItem {
  id: string;
  name: string;
}

export interface PendingDeleteOptions {
  delayMs?: number;
  /** Writes the real delete. Called at most once per request. */
  commit: (id: string) => void;
  /** The pending item changed (null = nothing pending). */
  onChange: (pending: PendingItem | null) => void;
}

export interface PendingDeleteController {
  /** Start a pending delete. If one is already pending it is committed first. */
  request: (id: string, name: string) => void;
  /** Cancel the pending delete; commit is never called for it. */
  undo: () => void;
  /** Commit the pending delete now (no-op when nothing is pending). */
  flush: () => void;
  current: () => PendingItem | null;
}

export function createPendingDelete(opts: PendingDeleteOptions): PendingDeleteController {
  const delayMs = opts.delayMs ?? UNDO_DELAY_MS;
  let item: PendingItem | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const flush = () => {
    const done = item;
    if (!done) return;
    clear();
    item = null;
    opts.onChange(null);
    opts.commit(done.id);
  };

  return {
    request(id, name) {
      if (item) flush(); // a second delete: the first one is final now
      item = { id, name };
      opts.onChange(item);
      timer = setTimeout(flush, delayMs);
    },
    undo() {
      if (!item) return;
      clear();
      item = null;
      opts.onChange(null);
    },
    flush,
    current: () => item,
  };
}
