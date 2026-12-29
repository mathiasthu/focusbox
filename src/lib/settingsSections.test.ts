import { describe, expect, it } from "vitest";
import { resolveSection, visibleSections } from "./settingsSections";

describe("visibleSections", () => {
  it("shows everything on the full desktop app", () => {
    expect(visibleSections({ todayAvailable: true, guardAvailable: true, demo: false })).toEqual([
      "general",
      "today",
      "timer",
      "guard",
      "connections",
      "account",
    ]);
  });

  it("hides Today, Focus guard and Connections in the web app", () => {
    expect(visibleSections({ todayAvailable: false, guardAvailable: false, demo: false })).toEqual([
      "general",
      "timer",
      "account",
    ]);
  });

  it("keeps the phone on General and Account, even when resized from Timer", () => {
    const phone = visibleSections({ mobileWeb: true, todayAvailable: false, guardAvailable: false, demo: false });
    expect(phone).toEqual(["general", "account"]);
    expect(resolveSection("timer", phone)).toBe("general");
    expect(visibleSections({ mobileWeb: true, todayAvailable: false, guardAvailable: false, demo: true }))
      .toEqual(["general"]);
  });

  it("hides Account and the Today sections in the demo", () => {
    expect(visibleSections({ todayAvailable: true, guardAvailable: true, demo: true })).toEqual([
      "general",
      "timer",
      "guard",
    ]);
  });

  it("keeps the guard without Today", () => {
    expect(visibleSections({ todayAvailable: false, guardAvailable: true, demo: false })).toContain("guard");
  });
});

describe("resolveSection", () => {
  const web = visibleSections({ todayAvailable: false, guardAvailable: false, demo: false });
  it("opens on General by default", () => {
    expect(resolveSection(undefined, web)).toBe("general");
  });
  it("opens the wanted section when it exists", () => {
    const all = visibleSections({ todayAvailable: true, guardAvailable: true, demo: false });
    expect(resolveSection("connections", all)).toBe("connections");
  });
  it("falls back to General when the section is hidden", () => {
    expect(resolveSection("connections", web)).toBe("general");
  });
});
