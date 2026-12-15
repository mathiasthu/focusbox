import { describe, expect, it } from "vitest";
import { nextTickDelay, TICK_SLACK_MS } from "./timerTick";

const shown = (ms: number) => Math.max(0, Math.ceil(ms / 1000));

describe("when the running timer redraws", () => {
  it("wakes just after the readout changes, not on every frame", () => {
    expect(nextTickDelay(5_400)).toBe(400 + TICK_SLACK_MS);
    expect(nextTickDelay(5_000)).toBe(1000 + TICK_SLACK_MS);
    expect(nextTickDelay(1)).toBe(1 + TICK_SLACK_MS);
  });

  it("the readout has moved on by one second when the tick lands", () => {
    for (const remaining of [1_800_000, 59_999, 5_400, 5_000, 1_001, 999]) {
      const after = remaining - nextTickDelay(remaining);
      expect(shown(after)).toBe(shown(remaining) - 1);
    }
  });

  it("is done at zero", () => {
    expect(nextTickDelay(0)).toBe(0);
    expect(nextTickDelay(-20)).toBe(0);
  });
});
