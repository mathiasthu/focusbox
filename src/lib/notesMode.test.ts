import { describe, expect, it } from "vitest";
import { guestsLabel } from "./calendarEdit";
import { notesModeHint } from "./todaySettings";

describe("notesModeHint", () => {
  it("says what Looks right also writes", () => {
    expect(notesModeHint("steps", true)).toContain("Todoist subtasks");
    // No Claude key, no steps: then nothing goes to Todoist and the card mustn't say so.
    expect(notesModeHint("steps", false)).toBe("Also goes in your notes.");
    expect(notesModeHint("tasks", true)).toBe("Also goes in your notes.");
    expect(notesModeHint("off", true)).toBe("");
  });
});

describe("guestsLabel", () => {
  it("counts other people, and is empty without any", () => {
    expect([guestsLabel(1), guestsLabel(3), guestsLabel(0), guestsLabel(undefined)]).toEqual(["1 guest", "3 guests", "", ""]);
  });
});
