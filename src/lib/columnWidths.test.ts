import { describe, expect, it } from "vitest";
import { FOCUS_MIN, LEFT_DEFAULT, LEFT_MAX, LEFT_MIN, NOTES_MIN, SNAP_PX, dragTo, resolve } from "./columnWidths";

const NONE = { left: null, focus: null };

describe("resolve: column widths", () => {
  it("never dragged: default left width, then 1fr / 1fr", () => {
    expect(resolve(NONE, 1400, true)).toEqual({ left: LEFT_DEFAULT, focus: (1400 - LEFT_DEFAULT) / 2 });
    expect(resolve(NONE, 960, false)).toEqual({ left: 0, focus: 480 });
  });

  it("keeps a dragged width inside each column's minimum", () => {
    expect(resolve({ left: 100, focus: 100 }, 1400, true)).toEqual({ left: LEFT_MIN, focus: FOCUS_MIN });
    expect(resolve({ left: 900, focus: null }, 1400, true).left).toBe(LEFT_MAX);
    const wide = resolve({ left: 320, focus: 5000 }, 1400, true);
    expect(1400 - wide.left - wide.focus).toBe(NOTES_MIN);
  });

  it("falls back to an even split on a window too small for every minimum", () => {
    expect(resolve({ left: null, focus: 600 }, 720, false)).toEqual({ left: 0, focus: 360 });
  });

  it("the left column is never narrower than its header needs, and the default fits it", () => {
    expect(LEFT_MIN).toBeGreaterThanOrEqual(294);
    expect(LEFT_DEFAULT).toBeGreaterThanOrEqual(LEFT_MIN);
    expect(resolve({ left: 220, focus: null }, 1440, true).left).toBe(LEFT_MIN);
    // Still room for every column at the smallest window that shows the left column.
    expect(resolve(NONE, 1100, true)).toEqual({ left: LEFT_DEFAULT, focus: FOCUS_MIN });
  });

  it("a drag that ends near the default width snaps to the default", () => {
    expect(dragTo("left", LEFT_DEFAULT + SNAP_PX, 1440, LEFT_DEFAULT)).toBeNull();
    expect(dragTo("left", LEFT_DEFAULT - 9.6, 1440, LEFT_DEFAULT)).toBeNull();
    expect(dragTo("left", LEFT_DEFAULT + SNAP_PX + 1, 1440, LEFT_DEFAULT)).toBe(LEFT_DEFAULT + SNAP_PX + 1);
    // Timer column: the default is half of what the left column leaves.
    const half = (1440 - 320) / 2;
    expect(dragTo("focus", half + 10, 1440, 320)).toBeNull();
    expect(dragTo("focus", half + 40.4, 1440, 320)).toBe(half + 40);
  });

  it("the left width only counts while the left column is shown", () => {
    expect(resolve({ left: 400, focus: null }, 1000, false)).toEqual({ left: 0, focus: 500 });
  });
});
