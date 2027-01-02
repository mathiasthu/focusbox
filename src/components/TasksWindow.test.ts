import "../lib/testDomShim";
import { describe, expect, it } from "vitest";
import { awayText } from "./TasksWindow";

describe("the separate Tasks window", () => {
  it("shows the tasks while the plan is open, also before the first answer", () => {
    for (const plan of ["yes", "unknown"] as const) expect(awayText(plan, true, false)).toBeNull();
  });
  it("keeps showing them until the lock has fallen here", () => {
    expect(awayText("no", true, false)).toBeNull();
  });
  it("doesn't call it disconnected when it's the plan, whatever the main window said", () => {
    for (const off of [true, false]) {
      expect(awayText("no", false, off)).toMatch(/part of the plan.*still in Todoist/);
      expect(awayText("expired", false, off)).toMatch(/internet.*log in/);
      expect(awayText("expired", false, off)).not.toMatch(/part of the plan/);
    }
  });
  it("gives the plan as the reason when the main window was a moment earlier", () => {
    expect(awayText("no", true, true)).toMatch(/part of the plan/);
  });
  it("still says so when Todoist itself was disconnected", () => {
    expect(awayText("yes", true, true)).toMatch(/disconnected/);
  });
});
