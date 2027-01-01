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
  step: "offer", graceSecs: 30, apps: [], sites: false, picked: [], browser: null, going: false,
  answer: nothing, toggle: nothing, done: nothing, allow: nothing, skip: nothing, ...o,
});
const html = (o: Partial<Offer>) => renderToStaticMarkup(createElement(DriftOffer, { offer: offer(o) }));
const text = (o: Partial<Offer>) =>
  html(o).replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/&#x27;/g, "'").replace(/^\||\|$/g, "");

describe("the offer on the focus screen", () => {
  it("asks once, in these words", () => {
    expect(text({})).toBe(
      "Want a nudge if you drift off?|After 30 seconds in another app or on another site, Focusbox covers the screen and asks if it's part of the task.|Yes, ask me|No thanks",
    );
    // The time is the one that is set, in case it was changed before.
    expect(text({ graceSecs: 60 })).toContain("After 1 minute in another app");
    expect(text({ graceSecs: 120 })).toContain("After 2 minutes in another app");
    expect(text({ step: null })).toBe("");
  });

  it("lists the running apps with none picked", () => {
    const apps = [{ bundleId: "com.example.writer", name: "Paper Writer" }, { bundleId: "com.example.sketch", name: "Pixel Sketch" }];
    expect(text({ step: "apps", apps })).toBe("Which apps do you need for this task?|Paper Writer|Pixel Sketch|Focusbox asks about the rest.|That's all");
    // A browser is not in the list: say why not.
    expect(text({ step: "apps", apps, sites: true })).toContain("|Focusbox asks about the rest, and per site in your browser.|");
    expect(html({ step: "apps", apps })).not.toContain('aria-pressed="true"');
    expect(html({ step: "apps", apps, picked: ["com.example.sketch"] })).toMatch(/aria-pressed="true".*?Pixel Sketch/);
  });

  it("says what it reads in which browser, and after a no where to allow it", () => {
    const browser = { bundleId: "com.google.Chrome", name: "Google Chrome", purpose: "browser" as const };
    expect(text({ step: "site", browser: { ...browser, status: "needs_consent" } })).toBe(
      "Can Focusbox see which site is open in Google Chrome?|It only reads the addresses of your tabs. Click Allow, then say yes when your Mac asks.|Allow|Later",
    );
    expect(text({ step: "site", browser: { ...browser, status: "denied" } })).toBe(
      "Focusbox can't see which site you're on.|In System Settings, under Automation, turn on Google Chrome for Focusbox.|Open System Settings|Later",
    );
    // Put off: it may not say that all of it is on.
    expect(text({ step: "partly", browser: { ...browser, status: "needs_consent" } })).toBe("It's on for apps. For websites, allow Google Chrome later in Settings, under Focus guard.");
  });

  it("ends with one line", () => {
    expect(text({ step: "on" })).toBe("It's on. After this block you can change it in Settings, under Focus guard.");
    expect(text({ step: "later" })).toBe("You can turn it on later in Settings, under Focus guard.");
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
