import { expect, test } from "vitest";
import { pulledOut, windowSpot } from "./taskPanel";

test("a click or a wiggle on the Tasks header does not pull it out", () => {
  expect(pulledOut(0, 0)).toBe(false);
  expect(pulledOut(6, -6)).toBe(false);
  expect(pulledOut(12, 0)).toBe(true);
  expect(pulledOut(-9, 9)).toBe(true);
});

test("the new window opens with its header under the pointer, on screen", () => {
  expect(windowSpot(900, 400)).toEqual({ x: 840, y: 356 });
  expect(windowSpot(20.4, 10)).toEqual({ x: 0, y: 0 });
});
