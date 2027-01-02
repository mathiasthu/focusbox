// The start nudge row with and without the plan. Drawn to plain HTML: no clicks.
import "../lib/testDomShim";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import FocusGuardSettings, { type GuardExtras } from "./FocusGuardSettings";
import { DEFAULT_GUARD_PREFS } from "../lib/focusGuard";

const extras = (paidOpen: boolean): GuardExtras => ({
  paidOpen,
  alwaysAllow: { apps: [], domains: [] },
  onAlwaysAllowChange() {},
  lists: { overrides: {}, projects: [] },
  onOverridesChange() {},
  onProjectsChange() {},
  pausedUntil: 0,
  onPause() {},
  onResume() {},
  startStopped: true,
  onStartResume() {},
});
// On since before the plan ended.
const prefs = { ...DEFAULT_GUARD_PREFS, enabled: true, startNudge: { ...DEFAULT_GUARD_PREFS.startNudge, enabled: true } };
const draw = (paidOpen: boolean) =>
  renderToStaticMarkup(createElement(FocusGuardSettings, {
    prefs, onChange() {}, onOpenStats() {}, previewTask: "", extras: extras(paidOpen), onOpenConnections() {},
  })).replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("the start nudge in Settings", () => {
  it("can be set by someone with the plan", () => {
    const html = draw(true);
    for (const part of ['aria-label="Start nudge"', "Work hours", "Stopped for today.", "Needs the Today view."]) expect(html).toContain(part);
    expect(html).not.toContain("See the plan");
  });

  it("is shown as part of the plan to everyone else, without a switch that does nothing", () => {
    const html = draw(false);
    expect(html).toContain("Start nudge");
    expect(html).toContain("This is part of the plan");
    expect(html).toContain("See the plan");
    for (const part of ['aria-label="Start nudge"', "Work hours", "Stopped for today."]) expect(html).not.toContain(part);
  });

  it("leaves the question itself as it is without the plan", () => {
    const html = draw(false);
    for (const part of ['aria-label="Focus guard"', "Grace period", "Idle after", "Block new tasks completely", "Preview nudge", "Stats"]) expect(html).toContain(part);
    expect(html).not.toMatch(/Todoist key/);
  });
});
