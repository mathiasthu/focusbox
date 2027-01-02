import { describe, expect, it } from "vitest";
import { ownListShows, todoistOn } from "./ownList";

describe("Focusbox's own task list", () => {
  it("shows whenever Todoist isn't the list, also with the Today view on", () => {
    expect(ownListShows(false, false)).toBe(true);
    expect(ownListShows(false, true)).toBe(true); // Todoist connected, but the view is off or closed
    expect(ownListShows(true, false)).toBe(true); // only a calendar
    expect(ownListShows(true, true)).toBe(false);
  });
});

describe("whether Todoist is connected", () => {
  it("follows the answer", () => {
    expect(todoistOn({ todoist: true }, false)).toBe(true);
    expect(todoistOn({ todoist: false }, true)).toBe(false);
  });
  it("until there is one, stays what it was, so nothing flashes", () => {
    expect(todoistOn(null, true)).toBe(true);
    expect(todoistOn(null, false)).toBe(false);
  });
  it("a key that couldn't be read is not an answer: nothing changes lists over it", () => {
    expect(todoistOn({ todoist: false, todoistUnread: true }, true)).toBe(true);
    expect(todoistOn({ todoist: false, todoistUnread: true }, false)).toBe(false);
    expect(todoistOn({ todoist: false, todoistUnread: false }, true)).toBe(false);
  });
});
