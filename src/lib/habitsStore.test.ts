import "./testDomShim";
import { describe, expect, it, vi } from "vitest";
import { newHabit, toggleDay } from "./habits";

describe("saving habits on the phone", () => {
  it("shows a failed write until the newest toggle reaches storage", async () => {
    // The test shim provides window but no document.
    vi.stubGlobal("document", new EventTarget());
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { loadHabits, saveHabits, flushHabits, watchHabitSaving } = await import("./habitsStore");
      const failed = vi.fn();
      watchHabitSaving(failed);
      await loadHabits();
      const habit = newHabit("Walk", 0, 1);
      const ticked = toggleDay(habit, "2026-12-29", 2);
      const unticked = toggleDay(ticked, "2026-12-29", 3);
      const full = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
        throw new Error("QuotaExceededError");
      });
      saveHabits([ticked]);
      expect(await flushHabits()).toBe(false);
      expect(failed).toHaveBeenLastCalledWith("retry");
      full.mockRestore();
      saveHabits([unticked]);
      expect(await flushHabits()).toBe(true);
      expect(failed).toHaveBeenLastCalledWith(null);
      expect(await loadHabits()).toEqual([unticked]);
      watchHabitSaving(null);
    } finally {
      warn.mockRestore();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      localStorage.clear();
    }
  });

  it("refuses to overwrite unreadable local habits and reports that retry cannot save them", async () => {
    vi.stubGlobal("document", new EventTarget());
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { loadHabits, saveHabits, flushHabits, watchHabitSaving } = await import("./habitsStore");
      const issue = vi.fn();
      watchHabitSaving(issue);
      localStorage.setItem("focusbox-habits", "unreadable");
      await loadHabits();
      saveHabits([newHabit("Walk", 0, 1)]);
      expect(await flushHabits()).toBe(false);
      expect(issue).toHaveBeenLastCalledWith("unreadable");
      expect(localStorage.getItem("focusbox-habits")).toBe("unreadable");
      watchHabitSaving(null);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      localStorage.clear();
    }
  });
});
