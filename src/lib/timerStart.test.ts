import { describe, expect, it } from "vitest";
import { clockAfterDone, planTaskStart } from "./timerStart";

describe("Start this task", () => {
  it("starts from idle, and goes on from a pause of its own", () => {
    expect(planTaskStart("set timer", null, "a")).toBe("start");
    expect(planTaskStart("paused", null, "a")).toBe("start");
    expect(planTaskStart("paused", "a", "a")).toBe("start");
  });
  it("never takes over the minutes another task left", () => {
    expect(planTaskStart("paused", "b", "a")).toBe("switch");
    expect(planTaskStart("paused", null, "a", true)).toBe("switch");
    expect(planTaskStart("focusing", null, "a", true)).toBe("switch");
  });
  it("starts again after the time ran out", () => {
    expect(planTaskStart("time's up", null, "a")).toBe("restart");
  });
  it("a running clock without a task takes the task", () => {
    expect(planTaskStart("focusing", null, "a")).toBe("attach");
  });
  it("a clock on another task moves over, on the same task it stays", () => {
    expect(planTaskStart("focusing", "b", "a")).toBe("switch");
    expect(planTaskStart("focusing", "a", "a")).toBe("none");
  });
});

describe("the clock of a finished task", () => {
  const base = { timerStatus: "focusing", activeId: "a", pendingId: null, heldId: null, closingIds: [] as string[] };
  it("holds when its own task is ticked", () => {
    expect(clockAfterDone({ ...base, pendingId: "a" })).toBe("hold");
  });
  it("also when it was on hold already", () => {
    expect(clockAfterDone({ ...base, timerStatus: "paused", pendingId: "a" })).toBe("hold");
  });
  it("a second tick within the undo time closes the first, it is no Undo", () => {
    expect(clockAfterDone({ ...base, timerStatus: "paused", heldId: "a", pendingId: "b", closingIds: ["a"] })).toBe("clear");
  });
  it("leaves it alone when another task is ticked", () => {
    expect(clockAfterDone({ ...base, pendingId: "b" })).toBe("leave");
    expect(clockAfterDone(base)).toBe("leave");
  });
  it("waits while Undo is still possible", () => {
    expect(clockAfterDone({ ...base, timerStatus: "paused", pendingId: "a", heldId: "a" })).toBe("leave");
  });
  it("goes on after Undo", () => {
    expect(clockAfterDone({ ...base, timerStatus: "paused", heldId: "a" })).toBe("resume");
  });
  it("is cleared once the task is closed", () => {
    expect(clockAfterDone({ ...base, timerStatus: "paused", heldId: "a", closingIds: ["a"] })).toBe("clear");
    expect(clockAfterDone({ ...base, timerStatus: "paused", heldId: "a", activeId: null })).toBe("clear");
  });
  it("leaves the next task's clock alone when that was started in between", () => {
    expect(clockAfterDone({ ...base, activeId: "b", heldId: "a", pendingId: "a" })).toBe("leave");
    expect(clockAfterDone({ ...base, activeId: "b", heldId: "a" })).toBe("leave");
  });
});
