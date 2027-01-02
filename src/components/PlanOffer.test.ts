// What Settings says in Today and Connections without the plan. Drawn to plain HTML: no clicks.
import "../lib/testDomShim";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PlanOffer, { nextStep, PRIVACY_URL, TERMS_URL } from "./PlanOffer";
import PlanNotice from "./PlanNotice";
import TodaySettings, { StillConnectedRows } from "./TodaySettings";
import { PLAN_MONTH, PLAN_PARTS, PLAN_RENEWS, PLAN_YEAR, planStarts } from "../lib/planTexts";
import type { TodayStatus } from "../lib/todayBridge";

const sync = {
  email: null as string | null,
  signInExpired: false,
  billingEnabled: false,
  trialAvailable: true,
  startCheckout: async () => "",
  cancelPaymentWait: () => {},
};
const me = { ...sync, email: "sam@example.com", billingEnabled: true };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const draw = (plan: "no" | "expired", s: typeof sync) => text(renderToStaticMarkup(createElement(PlanOffer, { plan, sync: s, onAccount: () => {} })));

describe("the offer", () => {
  it("says what is in it, both prices, how it starts and that it renews, before anyone pays", () => {
    for (const s of [sync, me]) {
      const said = draw("no", s);
      for (const part of [...PLAN_PARTS, PLAN_MONTH, PLAN_YEAR, PLAN_RENEWS, planStarts(true)]) expect(said).toContain(part);
    }
  });
  it("promises no free days to an account that had them", () => {
    expect(draw("no", { ...me, trialAvailable: false })).toContain(planStarts(false));
  });
  it("links to the terms beside the buy buttons, at addresses the app may open", () => {
    expect(draw("no", me)).toContain("By buying the plan you accept the terms and the privacy policy .");
    const main = JSON.parse(readFileSync(new URL("../../src-tauri/capabilities/default.json", import.meta.url), "utf8"));
    const open = main.permissions.find((p: { identifier?: string }) => p.identifier === "opener:allow-open-url").allow.map((a: { url: string }) => a.url);
    expect(open).toEqual(expect.arrayContaining([TERMS_URL, PRIVACY_URL]));
  });
  it("leads to the account first, and sells only to someone who is signed in", () => {
    expect(nextStep("no", sync)).toBe("sign-in");
    expect(nextStep("no", me)).toBe("buy");
    expect(nextStep("no", { ...me, signInExpired: true })).toBe("log-in");
    expect(nextStep("no", { ...me, billingEnabled: false })).toBe("account"); // no answer from the server yet
  });
  it("never sells to someone whose plan couldn't be checked", () => {
    for (const s of [sync, me, { ...me, signInExpired: true }]) {
      const said = draw("expired", s);
      expect(nextStep("expired", s)).not.toBe("buy");
      expect(said).toMatch(/internet/);
      expect(said).toMatch(/log in/i);
      for (const price of [PLAN_MONTH, PLAN_YEAR, PLAN_RENEWS]) expect(said).not.toContain(price);
    }
  });
});

describe("Settings, Today", () => {
  it("calls it Ask Claude, as the offer does", () => {
    const said = (classic: boolean) =>
      renderToStaticMarkup(createElement(TodaySettings, {
        enabled: true, onEnabledChange() {}, model: "haiku", onModelChange() {}, topicsOn: true, onTopicsChange() {}, notesMode: "off", classic,
        onNotesModeChange() {}, dayStyle: "boxes", onDayStyleChange() {}, askOn: true, onAskChange() {}, projectNames: () => [], onFirstChange() {},
        atICloud: false, onConnectionsChanged() {},
      }));
    for (const html of [said(true), said(false)]) {
      expect(html).toContain("and Ask Claude.");
      expect(html).not.toContain("Ask Focusbox");
    }
  });
});

describe("what is still connected without the plan", () => {
  const rows = (s: Partial<TodayStatus>) =>
    text(renderToStaticMarkup(createElement(StillConnectedRows, {
      status: { todoist: false, claude: false, google: "disconnected", googleEmail: null, ...s }, busy: null, error: null, onRemove: () => {},
    })));
  it("can be taken away, and only that", () => {
    const all = rows({ todoist: true, claude: true, google: "connected", googleEmail: "sam@example.com", icloud: "reconnect" });
    for (const name of ["Todoist", "Claude", "Google Calendar", "iCloud Calendar"]) expect(all).toContain(name);
    expect(all).toContain("sam@example.com");
    expect(all.match(/Remove|Disconnect/g)).toHaveLength(4);
    expect(all).not.toMatch(/Save|Connect\b|Reconnect/);
  });
  it("says nothing when there is nothing", () => {
    expect(rows({})).toBe("");
    expect(rows({ google: "unavailable" })).toBe("");
  });
});

describe("the line after the plan is gone", () => {
  const line = (why: "over" | "out" | "expired", todoist = true) =>
    text(renderToStaticMarkup(createElement(PlanNotice, { why, todoist, onPlan: () => {}, onAccount: () => {}, onPutAway: () => {} })));
  it("says where everything is", () => {
    expect(line("over")).toMatch(/plan has ended.*connections are kept.*still in Todoist.*See the plan/);
    expect(line("over", false)).not.toMatch(/Todoist/);
  });
  it("doesn't call it ended when someone logged out or had no connection", () => {
    for (const why of ["out", "expired"] as const) expect(line(why)).not.toMatch(/ended|See the plan/);
  });
});
