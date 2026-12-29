import "./testDomShim";
import { afterEach, describe, expect, it } from "vitest";
import { getHabitsEnabled, getPhoneHabitsEnabled, storeHabitsEnabled, storePhoneHabitsEnabled } from "./habitsVisibility";

afterEach(() => {
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

describe("the phone's habit list", () => {
  it("shows synced habits by default even when the old desktop switch was saved as off", () => {
    storeHabitsEnabled(false);
    expect(getPhoneHabitsEnabled()).toBe(true);
    expect(getHabitsEnabled()).toBe(false);
    storePhoneHabitsEnabled(false);
    storeHabitsEnabled(true);
    expect(getPhoneHabitsEnabled()).toBe(false);
    expect(getHabitsEnabled()).toBe(true);
    storePhoneHabitsEnabled(true);
    expect(getPhoneHabitsEnabled()).toBe(true);
  });

  it("neither reads nor changes the preference in the demo", () => {
    storePhoneHabitsEnabled(true);
    window.history.replaceState({}, "", "/demo");
    expect(getPhoneHabitsEnabled()).toBe(false);
    storePhoneHabitsEnabled(false);
    window.history.replaceState({}, "", "/");
    expect(getPhoneHabitsEnabled()).toBe(true);
  });
});
