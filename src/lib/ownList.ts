// Focusbox's own task list shows whenever Todoist isn't the list: without the plan, with the Today
// view off, and with a calendar alone. New tasks go where the list is.

const KEY = "focusbox-today-todoist";

export function ownListShows(todayOn: boolean, todoist: boolean): boolean {
  return !todayOn || !todoist;
}

/** Until the keychain is read, what it was before: the wrong list would flash at every start. The
 *  same when it couldn't be read, which happens right after the Mac starts. */
export function todoistOn(status: { todoist: boolean; todoistUnread?: boolean } | null, before: boolean): boolean {
  return status && !status.todoistUnread ? status.todoist : before;
}

/** Null: never read on this device. */
export function lastTodoist(): boolean | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === null ? null : v === "1";
  } catch {
    return null;
  }
}

export function rememberTodoist(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* private mode or full: the next start guesses again */
  }
}
