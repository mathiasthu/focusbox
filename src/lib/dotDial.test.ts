import { describe, expect, it } from "vitest";
import { dotScale, heartRadius, lowerFirst, maskShare, minutesForScale, minuteWord, slicePath, lengthWord, readMinutes, timeWord } from "./dotDial";

describe("the slice", () => {
  it("nothing at the start, the whole disc at the end", () => {
    expect(slicePath(0)).toBe("");
    expect(slicePath(1)).toContain("A100.4 100.4 0 1 1");
  });
  it("is never broken in between", () => {
    for (let g = 0.001; g < 1; g += 0.007) expect(slicePath(g)).not.toMatch(/NaN|undefined|Infinity/);
  });
  it("goes the long way round after half", () => {
    expect(slicePath(0.4)).toContain(" 0 0 1 ");
    expect(slicePath(0.6)).toContain(" 0 1 1 ");
  });
  it("the number keeps one colour while the slice is thin", () => {
    expect(maskShare(0.05)).toBe(0);
    expect(maskShare(0.5)).toBe(0.5);
    expect(maskShare(0.95)).toBe(1);
    expect(heartRadius(0.5)).toBe(0);
    expect(heartRadius(0.95)).toBe(62);
  });
});

describe("pulling the edge", () => {
  it("comes back to the same minutes", () => {
    for (const m of [5, 10, 25, 45, 60]) expect(minutesForScale(dotScale(m), 5, 60)).toBe(m);
  });
  it("stops at the ends", () => {
    expect(minutesForScale(0, 5, 60)).toBe(5);
    expect(minutesForScale(9, 5, 60)).toBe(60);
  });
});

describe("a length typed by hand", () => {
  it.each([
    ["90", 90], [" 90 min ", 90], ["1.5", 90], ["1,5", 90], ["2h", 120], ["2 hours", 120], ["1h30", 90], ["1:30", 90], ["1:75", 0], ["1.5h", 90], ["1 u 15", 75], ["100", 100],
    ["7.5 min", 8], ["", 0], ["soon", 0], ["-5", 0], ["0", 0], ["2h61x", 0],
  ])("%s is %s minutes", (raw, want) => {
    expect(readMinutes(raw)).toBe(want);
  });
  it("in a sentence", () => {
    expect([1, 45, 60, 100, 135, 240].map(timeWord)).toEqual(["1 minute", "45 minutes", "1 hour", "1 h 40", "2 h 15", "4 hours"]);
  });
  it("on a button", () => {
    expect([25, 60, 90, 100, 120].map(lengthWord)).toEqual(["25", "1 h", "1.5 h", "1 h 40", "2 h"]);
  });
});

it("words", () => {
  expect(minuteWord(1)).toBe("1 minute");
  expect(minuteWord(5)).toBe("5 minutes");
  expect(lowerFirst("Write back")).toBe("write back");
  expect(lowerFirst("PDF it")).toBe("PDF it");
  expect(lowerFirst("I call Sam")).toBe("I call Sam");
});
