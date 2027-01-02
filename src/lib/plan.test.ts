import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentPlan, K_PLAN, loadPlan, noPlan, PLAN_OFFLINE_MS, planActive, planOpen, planState, savePlan } from "./plan";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const yes = { account: "a1", active: true, checkedAt: NOW };
let kept: Map<string, string>;

beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("planActive", () => {
  it("follows the server, also for a free account without a subscription", () => {
    expect(planActive({ syncEnabled: true, subscriptionStatus: "none" })).toBe(true);
    expect(planActive({ syncEnabled: true, subscriptionStatus: "trialing" })).toBe(true);
    expect(planActive({ syncEnabled: false, subscriptionStatus: "none" })).toBe(false);
    expect(planActive({ syncEnabled: false, subscriptionStatus: "canceled" })).toBe(false);
  });
  it("stays while Stripe tries a failed card again, and ends when it gives up", () => {
    expect(planActive({ syncEnabled: false, subscriptionStatus: "past_due" })).toBe(true);
    expect(planActive({ syncEnabled: false, subscriptionStatus: "unpaid" })).toBe(false);
  });
});

describe("planState", () => {
  it("is open before the first answer, so an update closes nothing", () => {
    expect(planState(null, NOW)).toBe("unknown");
    expect(planOpen("unknown")).toBe(true);
  });
  it("says no when the server said no or nobody is signed in", () => {
    expect(planState({ ...yes, active: false }, NOW)).toBe("no");
    expect(planState(noPlan(NOW), NOW)).toBe("no");
    expect(planOpen("no")).toBe(false);
  });
  it("lasts 30 days without a connection, then asks to connect instead of to buy", () => {
    expect(planState(yes, NOW + PLAN_OFFLINE_MS)).toBe("yes");
    expect(planState(yes, NOW + PLAN_OFFLINE_MS + 1)).toBe("expired");
    expect(planOpen("expired")).toBe(false);
  });
  it("doesn't last forever with a clock that was set back", () => {
    expect(planState(yes, NOW - DAY)).toBe("yes");
    expect(planState(yes, NOW - DAY - 1)).toBe("expired");
  });
});

describe("what is remembered", () => {
  it("keeps the answer and whose it is", () => {
    savePlan(yes);
    expect(loadPlan()).toEqual(yes);
    expect(currentPlan(NOW)).toBe("yes");
    savePlan(noPlan(NOW));
    expect(currentPlan(NOW)).toBe("no");
  });
  it.each(["", "null", "{", "1", '{"active":true}', '{"account":"a","active":"yes","checkedAt":1}', '{"account":"a","active":true,"checkedAt":null}'])(
    "takes damaged text as nothing remembered: %s",
    (raw) => {
      kept.set(K_PLAN, raw);
      expect(loadPlan()).toBeNull();
    },
  );
  it("works without storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    });
    expect(() => savePlan(yes)).not.toThrow();
    expect(currentPlan(NOW)).toBe("unknown");
  });
});
