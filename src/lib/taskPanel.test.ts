import { expect, test } from "vitest";
import { pulledOut, windowSpot } from "./taskPanel";

test("a click or a wiggle on the Tasks header does not pull it out", () => {
  expect(pulledOut(0, 0)).toBe(false);
  expect(pulledOut(6, -6)).toBe(false);
  expect(pulledOut(12, 0)).toBe(true);
  expect(pulledOut(-9, 9)).toBe(true);
});

test("the new window opens with its header under the pointer", () => {
  expect(windowSpot(300, 200)).toEqual({ x: 240, y: 156 });
  // Left of and above the main window is fine: that is where the pointer is.
  expect(windowSpot(20.4, 10)).toEqual({ x: -40, y: -34 });
  // At 125% zoom a page pixel is 1.25 points.
  expect(windowSpot(300, 200, 1.25)).toEqual({ x: 315, y: 206 });
});
