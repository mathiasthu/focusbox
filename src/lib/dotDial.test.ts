import { describe, expect, it } from "vitest";
import { dotRadius, dotScale, lowerFirst, minutesForScale, minuteWord, lengthWord, readMinutes, restMs, ringDash, ringFade, smallestDot, timeWord } from "./dotDial";

describe("the shrinking dot", () => {
  it("starts full and never gets smaller than its words need", () => {
    for (const size of [150, 200, 320, 420]) {
      expect(dotRadius(0, size)).toBe(100);
      expect(dotRadius(1, size)).toBeCloseTo(100 * smallestDot(size));
      expect(dotRadius(1.2, size)).toBe(dotRadius(1, size));
    }
    expect(smallestDot(420)).toBe(0.62);
    expect(smallestDot(200)).toBeGreaterThan(0.75);
  });
  it("only gets smaller, half the time is half the area that goes", () => {
    for (let g = 0; g < 1; g += 0.01) expect(dotRadius(g + 0.01, 420)).toBeLessThan(dotRadius(g, 420));
    const area = (g: number) => dotRadius(g, 420) ** 2;
    expect(area(0.5)).toBeCloseTo((area(0) + area(1)) / 2);
  });
});

describe("the open ring", () => {
  const whole = 2 * Math.PI * 91.5;
  /** From tip to tip, the round ends included, and how far the last tip is from the top. */
  const seen = (g: number) => Number(ringDash(g).dash.split(" ")[0]) + 17;
  const top = (g: number) => -Number(ringDash(g).offset) - 8.5;
  it("closed at the start, then exactly what is left, ending at the top", () => {
    expect(seen(0) - 17).toBeCloseTo(whole, 2);
    expect(Number(ringDash(0).offset)).toBeCloseTo(0);
    for (const g of [0.01, 0.25, 0.5, 0.9]) {
      expect(seen(g)).toBeCloseTo(whole * (1 - g), 2);
      expect(top(g)).toBeCloseTo(0);
    }
  });
  it("is never a broken dash", () => {
    for (const g of [-0.1, 0, 0.005, 0.3, 0.98, 0.999, 1, 1.5]) expect(ringDash(g).dash).toMatch(/^\d+\.\d{3} 615$/);
  });
  it("the last bit fades instead of staying behind", () => {
    expect(ringFade(0.9)).toBe(1);
    expect(ringFade(0.985)).toBeLessThan(0.6);
    expect(ringFade(1)).toBe(0);
  });
});

describe("how often the edge moves", () => {
  it("less than a tenth of a pixel at a time, and rarely in a long block", () => {
    const px = (ms: number, total: number) => (ms / total) * 2 * Math.PI * 0.915 * 210;
    for (const m of [5, 25, 240]) expect(px(restMs("ring", 420, m * 60_000), m * 60_000)).toBeLessThan(0.1);
    expect(restMs("ring", 420, 5 * 60_000)).toBeLessThan(20);
    expect(restMs("shrink", 420, 25 * 60_000)).toBeGreaterThan(500);
    expect(restMs("shrink", 420, 240 * 60_000)).toBe(1000);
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
