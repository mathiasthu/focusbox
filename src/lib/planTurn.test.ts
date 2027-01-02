import { describe, expect, it } from "vitest";
import { noticeFor, readTurn, turnClosed, turnOpen, whyClosed, type PlanTurn } from "./planTurn";

const open: PlanTurn = { closed: null, away: false };

describe("the plan begins", () => {
  it("welcomes someone who just paid, or logs in here for the first time", () => {
    expect(turnOpen(null, "no")).toEqual({ next: open, welcome: true });
  });
  it("not after an update, a restart, or when the connection is back", () => {
    for (const before of [null, "unknown", "expired", "yes"] as const) expect(turnOpen(null, before).welcome).toBe(false);
  });
  it("not when the answer went to no and back, or someone logged out and in again", () => {
    expect(turnOpen(open, "no").welcome).toBe(false);
    expect(turnOpen({ closed: "out", away: true }, "no")).toEqual({ next: open, welcome: false });
    expect(turnOpen({ closed: "expired", away: true }, "expired").welcome).toBe(false);
  });
  it("again when it had ended and is bought again", () => {
    expect(turnOpen({ closed: "over", away: true }, "no")).toEqual({ next: open, welcome: true });
  });
});

describe("the plan is gone", () => {
  it("tells apart ended, logged out and not checked for too long", () => {
    expect(whyClosed("no", false)).toBe("over");
    expect(whyClosed("no", true)).toBe("out");
    expect(whyClosed("expired", false)).toBe("expired");
  });
  it("says nothing to someone who never had it", () => {
    expect(turnClosed(null, "over")).toBeNull();
    expect(noticeFor(null)).toBeNull();
  });
  it("says it once, until it is put away", () => {
    const m = turnClosed(open, "over")!;
    expect(noticeFor(m)).toBe("over");
    expect(turnClosed(m, "over")).toBe(m); // nothing new: nothing to store
    const put: PlanTurn = { ...m, away: true };
    expect(noticeFor(put)).toBeNull();
    expect(turnClosed(put, "over")).toBe(put);
  });
  it("says something new when it turns out the plan has ended after all", () => {
    expect(turnClosed({ closed: "expired", away: true }, "over")).toEqual({ closed: "over", away: false });
    expect(turnClosed({ closed: "expired", away: true }, "out")).toEqual({ closed: "out", away: true });
  });
  it("says nothing to someone who logs in without a plan: it may never have been theirs", () => {
    const m = turnClosed({ closed: "out", away: false }, "over");
    expect(m).toEqual({ closed: "over", away: true });
    expect(noticeFor(m)).toBeNull();
    expect(turnOpen(m, "no").welcome).toBe(true); // buying it still welcomes
  });
  it("remembers that it had ended when someone logs out afterwards, so buying it again still welcomes", () => {
    const m: PlanTurn = { closed: "over", away: true };
    expect(turnClosed(m, "out")).toBe(m);
  });
  it("is silent while the plan is open", () => {
    expect(noticeFor(open)).toBeNull();
  });
});

describe("what is stored", () => {
  it("reads back what was written, and nothing else", () => {
    expect(readTurn(JSON.stringify({ closed: "over", away: true }))).toEqual({ closed: "over", away: true });
    expect(readTurn(JSON.stringify(open))).toEqual(open);
    for (const bad of [null, "", "{", "1", "null", "[]", '{"closed":"x","away":true}', '{"closed":null}']) expect(readTurn(bad)).toBeNull();
  });
});
