import { describe, expect, it } from "vitest";
import { filterPosition, releaseFilter, settleFilter } from "./filterGesture";

describe("dragging the phone filter", () => {
  it("tracks in segment widths with gentle resistance past either end", () => {
    expect(filterPosition(.85)).toBe(.85);
    expect(filterPosition(1.75)).toBe(1.75);
    expect(filterPosition(-.2)).toBeLessThan(0);
    expect(filterPosition(-10)).toBeGreaterThan(-.1);
    expect(filterPosition(3)).toBeGreaterThan(2);
    expect(filterPosition(5)).toBeLessThan(2.1);
  });

  it("can move one or two segments, return to the start, and never wrap around", () => {
    expect(releaseFilter(.6, 0, 0)).toBe(1);
    expect(releaseFilter(1.7, 0, 0)).toBe(2);
    expect(releaseFilter(.1, 2, -6)).toBe(0);
    expect(releaseFilter(1.11, 1, -4)).toBe(1);
    expect(releaseFilter(5, 2, 1)).toBe(2);
    expect(releaseFilter(-1, 0, -3)).toBe(0);
  });

  it("distinguishes a quick flick from a short drag or a tremor", () => {
    expect(releaseFilter(.35, 0, 4)).toBe(1);
    expect(releaseFilter(1.65, 2, -4)).toBe(1);
    expect(releaseFilter(.35, 0, 0)).toBe(0);
    expect(releaseFilter(.08, 0, 12)).toBe(0);
    expect(releaseFilter(1, 0, 15)).toBe(1);
  });

  it("covers most of the distance in 80 ms and settles in under 200 ms", () => {
    expect(settleFilter(0, 0, 1, .08).x).toBeGreaterThan(.9);
    const end = settleFilter(0, 0, 2, .2);
    expect(2 - end.x).toBeLessThan(.002);
    expect(end.speed).toBeLessThan(.09);
  });

  it("turns smoothly when redirected and settles even after a paused frame", () => {
    const first = settleFilter(0, 0, 2, .05);
    expect(first.x).toBeGreaterThan(0);
    expect(first.x).toBeLessThan(2);
    expect(first.speed).toBeGreaterThan(0);
    expect(settleFilter(first.x, first.speed, 0, 0)).toEqual(first);
    expect(settleFilter(first.x, first.speed, 0, .28).x).toBeCloseTo(0, 2);
    expect(settleFilter(first.x, first.speed, 2, 10).x).toBe(2);
  });
});
