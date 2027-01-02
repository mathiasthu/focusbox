// "Save it for later" without Todoist: what came up goes to Focusbox's own task list.
//
// Only the main window writes that list, and the focus guard's question can be answered while it is
// still loading, or just before the app quits. So the guard keeps what was saved (focusguard.rs, in a
// file too) until this window says it is in the list and on disk. An item keeps its id on the way:
// offered twice, it is added once.
import type { SyncedTask } from "./syncTypes";
import { visibleTasks, type VisibleTask } from "./taskMap";

export interface Parked {
  id: string;
  text: string;
}

/** The list with these at the end, or null when none is new. One that was deleted since stays deleted. */
export function withParked(all: SyncedTask[], items: Parked[]): VisibleTask[] | null {
  const known = new Set(all.map((t) => t.id));
  const added: VisibleTask[] = [];
  for (const { id, text } of items) {
    const words = text.replace(/\s+/g, " ").trim();
    if (!words || known.has(id)) continue;
    known.add(id);
    added.push({ id, text: words, done: false });
  }
  return added.length ? [...visibleTasks(all), ...added] : null;
}

/**
 * Take over what waits. `keep` puts the items in the list and says whether they are on disk; `letGo`
 * tells the guard so and answers with what still waits. A save that failed leaves them there: they are
 * offered again with the next one, or at the next start.
 */
export async function takeParked(
  waiting: Parked[],
  keep: (items: Parked[]) => Promise<boolean>,
  letGo: (ids: string[]) => Promise<Parked[]>,
): Promise<void> {
  while (waiting.length && (await keep(waiting))) waiting = await letGo(waiting.map((p) => p.id));
}
