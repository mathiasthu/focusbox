import { describe, expect, it } from "vitest";
import { ZOOM_DEFAULT, ZOOM_STEPS, normalizeZoom, stepZoom, zoomForKey, zoomLabel } from "./zoom";

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mods,
});

describe("interface zoom", () => {
  it("offers the same steps as Claude, 50% to 200%", () => {
    expect(ZOOM_STEPS.map(zoomLabel)).toEqual(["50%", "67%", "75%", "80%", "90%", "100%", "110%", "125%", "150%", "175%", "200%"]);
  });

  it("reads anything stored as the nearest step, and junk as 100%", () => {
    expect(normalizeZoom("1.25")).toBe(1.25);
    expect(normalizeZoom(1.3)).toBe(1.25);
    expect(normalizeZoom(9)).toBe(2);
    expect(normalizeZoom("abc")).toBe(ZOOM_DEFAULT);
    expect(normalizeZoom(-1)).toBe(ZOOM_DEFAULT);
    expect(normalizeZoom(null)).toBe(ZOOM_DEFAULT);
  });

  it("steps in and out and stops at the ends", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(2, 1)).toBe(2);
    expect(stepZoom(0.5, -1)).toBe(0.5);
  });

  it("Cmd + / - / 0 on the Mac, Ctrl elsewhere", () => {
    expect(zoomForKey(key("=", { metaKey: true }), 1, true)).toBe(1.1);
    expect(zoomForKey(key("+", { metaKey: true }), 1, true)).toBe(1.1);
    expect(zoomForKey(key("-", { metaKey: true }), 1, true)).toBe(0.9);
    expect(zoomForKey(key("0", { metaKey: true }), 1.5, true)).toBe(1);
    expect(zoomForKey(key("=", { ctrlKey: true }), 1, true)).toBeNull();
    expect(zoomForKey(key("=", { ctrlKey: true }), 1, false)).toBe(1.1);
    expect(zoomForKey(key("=", { metaKey: true, altKey: true }), 1, true)).toBeNull();
    expect(zoomForKey(key("a", { metaKey: true }), 1, true)).toBeNull();
    expect(zoomForKey(key("="), 1, true)).toBeNull();
  });
});
