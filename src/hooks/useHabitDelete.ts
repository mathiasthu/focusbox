import { useEffect, useMemo, useRef, useState } from "react";
import { deleteHabit, type Habit } from "../lib/habits";
import {
  createPendingDelete,
  type PendingDeleteController,
  type PendingItem,
} from "../lib/pendingDelete";

/**
 * Undoable habit delete (see lib/pendingDelete.ts for why the tombstone is delayed).
 * Lives in App so the column, the narrow-window popover and the toast all see the same
 * pending state, and so the countdown survives the column being switched off.
 *
 * `habits` is the FULL list including tombstones, and `onChange` is App's updateHabits
 * (state + save + sync notify). The commit works on the latest list through a ref, never
 * on the list captured when Delete was clicked, so a tick or a sync merge during the
 * countdown is not overwritten. `onFlush` runs after a commit forced by the page hiding:
 * habitsStore debounces saves by 500ms and its own pagehide listener was registered first,
 * so without an explicit flush the delete would never reach disk.
 */
export function useHabitDelete(
  habits: Habit[],
  onChange: (next: Habit[]) => void,
  onFlush?: () => void,
) {
  const [pending, setPending] = useState<PendingItem | null>(null);
  const habitsRef = useRef(habits);
  const onChangeRef = useRef(onChange);
  const onFlushRef = useRef(onFlush);
  habitsRef.current = habits;
  onChangeRef.current = onChange;
  onFlushRef.current = onFlush;

  const ctlRef = useRef<PendingDeleteController | null>(null);
  if (ctlRef.current === null) {
    ctlRef.current = createPendingDelete({
      onChange: setPending,
      commit: (id) => {
        const list = habitsRef.current;
        const target = list.find((h) => h.id === id);
        if (!target || target.deleted) return; // already gone (deleted on another device)
        const now = Date.now();
        onChangeRef.current(list.map((h) => (h.id === id ? deleteHabit(h, now) : h)));
      },
    });
  }
  const ctl = ctlRef.current;

  // The page hiding (window closed, tab left, app minimised) or App unmounting commits the
  // delete at once: a timer can't be trusted to fire after that.
  useEffect(() => {
    const commitNow = () => {
      if (!ctl.current()) return;
      ctl.flush();
      onFlushRef.current?.();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") commitNow();
    };
    window.addEventListener("pagehide", commitNow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", commitNow);
      document.removeEventListener("visibilitychange", onVisibility);
      commitNow();
    };
  }, [ctl]);

  const pendingIds = useMemo<ReadonlySet<string>>(
    () => new Set(pending ? [pending.id] : []),
    [pending],
  );

  return {
    pending,
    /** Habits hidden because their delete is waiting out the undo window. */
    pendingIds,
    requestDelete: (habit: Habit) => ctl.request(habit.id, habit.name),
    undo: () => ctl.undo(),
  };
}
