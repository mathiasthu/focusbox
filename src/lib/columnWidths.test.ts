import { describe, expect, it } from "vitest";
import { FOCUS_MIN, LEFT_DEFAULT, LEFT_MAX, LEFT_MIN, NOTES_MIN, resolve } from "./columnWidths";

const NONE = { left: null, focus: null };

describe("resolve: column widths", () => {
  it("never dragged: the old 280px / 1fr / 1fr layout", () => {
    expect(resolve(NONE, 1400, true)).toEqual({ left: LEFT_DEFAULT, focus: 560 });
    expect(resolve(NONE, 960, false)).toEqual({ left: 0, focus: 480 });
  });

  it("keeps a dragged width inside each column's minimum", () => {
    expect(resolve({ left: 100, focus: 100 }, 1400, true)).toEqual({ left: LEFT_MIN, focus: FOCUS_MIN });
    expect(resolve({ left: 900, focus: null }, 1400, true).left).toBe(LEFT_MAX);
    const wide = resolve({ left: 280, focus: 5000 }, 1400, true);
    expect(1400 - wide.left - wide.focus).toBe(NOTES_MIN);
  });

  it("falls back to an even split on a window too small for every minimum", () => {
    expect(resolve({ left: null, focus: 600 }, 720, false)).toEqual({ left: 0, focus: 360 });
  });

  it("the left width only counts while the left column is shown", () => {
    expect(resolve({ left: 400, focus: null }, 1000, false)).toEqual({ left: 0, focus: 500 });
  });
});
