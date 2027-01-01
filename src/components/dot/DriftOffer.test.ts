// What the offer of the focus guard says in each step. Drawn to plain HTML: no browser, so no clicks.
import "../../lib/testDomShim";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { getGuardOffer, guardTask, READABLE_BROWSERS, storeGuardOffer } from "../../lib/focusGuard";
import DriftOffer, { type Offer } from "./DriftOffer";

const nothing = () => {};
const offer = (o: Partial<Offer>): Offer => ({
  step: "offer", graceSecs: 30, apps: [], picked: [], browser: null, going: false,
  answer: nothing, toggle: nothing, done: nothing, allow: nothing, skip: nothing, ...o,
});
const html = (o: Partial<Offer>) => renderToStaticMarkup(createElement(DriftOffer, { offer: offer(o) }));
const text = (o: Partial<Offer>) =>
  html(o).replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'").replace(/^\||\|$/g, "");

describe("the offer on the focus screen", () => {
  it("asks once, in these words", () => {
    expect(text({})).toBe(
      "Want a nudge if you drift off?|After 30 seconds in another app or on another site, Focusbox asks if it's part of the task.|Yes, ask me|No thanks",
    );
    // The time is the one that is set, in case it was changed before.
    expect(text({ graceSecs: 60 })).toContain("After 1 minute in another app");
    expect(text({ graceSecs: 120 })).toContain("After 2 minutes in another app");
    expect(text({ step: null })).toBe("");
  });

  it("lists the running apps with none picked", () => {
    const apps = [{ bundleId: "com.example.writer", name: "Paper Writer" }, { bundleId: "com.example.sketch", name: "Pixel Sketch" }];
    expect(text({ step: "apps", apps })).toBe("Which of these do you need for this task?|Paper Writer|Pixel Sketch|Focusbox asks about the rest.|Done");
    expect(html({ step: "apps", apps })).not.toContain('aria-pressed="true"');
    expect(html({ step: "apps", apps, picked: ["com.example.sketch"] })).toMatch(/aria-pressed="true".*?Pixel Sketch/);
  });

  it("says why macOS asks, and what to do about it", () => {
    const browser = { bundleId: "com.google.Chrome", name: "Google Chrome", purpose: "browser" as const };
    const asks = "To see which site you're on, your Mac asks for permission once.";
    expect(text({ step: "site", browser: { ...browser, status: "needs_consent" } })).toBe(`${asks}|Click Allow, then OK in the macOS prompt.|Allow|Later`);
    const denied = text({ step: "site", browser: { ...browser, status: "denied" } });
    expect(denied).toContain("turn on Google Chrome.");
    expect(denied).toContain("|Open System Settings|Later");
  });

  it("ends with one line", () => {
    expect(text({ step: "on" })).toBe("It's on. You can change it in Settings.");
    expect(text({ step: "later" })).toBe("You can turn it on later in Settings.");
  });
});

describe("its answer", () => {
  beforeEach(() => localStorage.clear());
  it("is kept on this computer; anything else counts as not answered", () => {
    expect(getGuardOffer()).toBeNull();
    storeGuardOffer("no");
    expect(getGuardOffer()).toBe("no");
    localStorage.setItem("focusbox-guard-offer", "maybe");
    expect(getGuardOffer()).toBeNull();
  });
});

it("leaves out exactly the browsers whose tabs the watcher reads", () => {
  const rust = readFileSync("src-tauri/src/focusguard.rs", "utf8");
  const list = /const BROWSERS: &\[\(&str, &str\)\] = &\[(.*?)\n\];/s.exec(rust)![1];
  expect([...list.matchAll(/^ {8}"([\w.]+)",$/gm)].map((m) => m[1])).toEqual(READABLE_BROWSERS);
});

it("the guard watches a task that was only typed, like one from Today", () => {
  expect(guardTask(null, "Write the report")).toEqual({ text: "Write the report", done: false });
});
