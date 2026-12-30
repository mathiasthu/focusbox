import { describe, expect, it } from "vitest";
import { crossesNote, noteGesture } from "./noteGesture";

describe("phone swipe", () => {
  it("locks the axis once the press leaves the tap area", () => {
    expect(noteGesture("tap", 5, -7)).toBe("tap");
    const scroll = noteGesture("tap", 12, -11);
    expect(scroll).toBe("scroll");
    expect(noteGesture(scroll, 95, -13)).toBe("scroll");
    const swipe = noteGesture("tap", -14, 2);
    expect(swipe).toBe("swipe");
    expect(noteGesture(swipe, 4, 19)).toBe("swipe");
  });

  it("tracks a short filter swipe without making checklist taps more sensitive", () => {
    expect(noteGesture("tap", 4, 1, 4)).toBe("swipe");
    expect(noteGesture("tap", 4, 1)).toBe("tap");
    expect(noteGesture("tap", 2, 4, 4)).toBe("scroll");
  });

  it("accepts either direction and lets the user pull back before releasing", () => {
    for (const direction of [-1, 1]) {
      expect(crossesNote(direction * 68, 250)).toBe(true);
      expect(crossesNote(direction * 68, 390)).toBe(false);
      expect(crossesNote(direction * 79, 600)).toBe(true);
      expect(crossesNote(direction * 15, 250)).toBe(false);
    }
  });
});
