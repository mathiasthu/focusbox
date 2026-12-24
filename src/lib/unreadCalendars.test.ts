import { describe, expect, it } from "vitest";
import { unreadText } from "./todayBridge";

describe("a calendar that couldn't be read is named", () => {
  it("one by name, several by number, none not at all", () => {
    expect(unreadText([])).toBe("");
    expect(unreadText(["Team"])).toBe('Couldn\'t load your calendar "Team"');
    expect(unreadText([""])).toBe("Couldn't load one of your calendars");
    expect(unreadText(["Team", "Holidays"])).toBe("Couldn't load 2 of your calendars");
  });
});
