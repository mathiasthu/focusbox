import "./testDomShim";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildStartConfig,
  EMPTY_START_MEMORY,
  getStartMemory,
  hhmmToMin,
  NUDGE_KEY_DELAY_MS,
  normalizeStartMemory,
  nudgeKeysReady,
  planStartTimer,
  resumeStart,
  START_OFF,
  storeStartMemory,
  stoppedToday,
  todayFacts,
  WEEKDAYS,
} from "./startNudge";
import { DEFAULT_GUARD_PREFS } from "./focusGuard";
import type { RankedTask, TodayTask } from "./todayRank";

function tt(p: Partial<TodayTask> = {}): TodayTask {
  return {
    id: "x",
    content: "Task",
    project: "Inbox",
    priority: 1,
    due: null,
    deadline: null,
    labels: [],
    minutes: null,
    parentId: null,
    ...p,
  };
}

function r(id: string): RankedTask {
  return { task: tt({ id, content: `Task ${id}` }), title: `Task ${id}`, reason: "Next in your list" };
}

beforeEach(() => {
  localStorage.clear();
});

describe("constants", () => {
  it("has the key delay, weekdays and the off payload", () => {
    expect(NUDGE_KEY_DELAY_MS).toBe(1000);
    expect(WEEKDAYS.map((d) => d.iso)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(START_OFF).toMatchObject({
      enabled: false,
      workStartMin: 540,
      workEndMin: 1080,
      days: [1, 2, 3, 4, 5, 6, 7],
      memory: EMPTY_START_MEMORY,
      freshId: 0,
      focusLine: "",
    });
    expect(START_OFF.today.state).toBe("none");
    expect(START_OFF.today.day).toBe("");
  });
});

describe("hhmmToMin", () => {
  it("parses HH:MM and rejects the rest", () => {
    expect(hhmmToMin("09:00")).toBe(540);
    expect(hhmmToMin("18:00")).toBe(1080);
    expect(hhmmToMin("24:00")).toBeNull();
    expect(hhmmToMin("9")).toBeNull();
  });
});

describe("start memory", () => {
  const fromRust = { stoppedDay: "2026-12-14", snoozedUntil: 1765700000000, snoozesInRow: 2, rowDay: "2026-12-14" };
  it("normalizes", () => {
    expect(normalizeStartMemory("x")).toEqual(EMPTY_START_MEMORY);
    expect(normalizeStartMemory(fromRust)).toEqual(fromRust);
    expect(
      normalizeStartMemory({ stoppedDay: "14/12", snoozedUntil: -5, snoozesInRow: 2.5, rowDay: 7 }),
    ).toEqual(EMPTY_START_MEMORY);
  });
  it("round-trips through localStorage", () => {
    storeStartMemory(fromRust);
    expect(getStartMemory()).toEqual(fromRust);
  });
  it("answers stoppedToday and resumeStart", () => {
    expect(stoppedToday(fromRust, "2026-12-14")).toBe(true);
    expect(stoppedToday(fromRust, "2026-12-15")).toBe(false);
    expect(resumeStart(fromRust).stoppedDay).toBe("");
  });
});

describe("todayFacts", () => {
  const three = [r("a"), r("b"), r("c")];
  it("is none without a view", () => {
    expect(todayFacts(null, null, null, 0, "2026-12-14")).toMatchObject({ state: "none", day: "" });
  });
  it("lists the rows", () => {
    expect(todayFacts({ state: "proposal", three }, three[0], null, 5, "2026-12-14")).toMatchObject({
      state: "proposal",
      rows: ["Task a", "Task b", "Task c"],
      loadedAt: 5,
      day: "2026-12-14",
    });
  });
  it("takes the current task and its first step", () => {
    const cur = { ...three[0], firstStep: "Open the deck and export it as PDF" };
    expect(todayFacts({ state: "active", three }, cur, "a", 5, "2026-12-14")).toMatchObject({
      currentId: "a",
      currentTitle: "Task a",
      firstStep: "Open the deck and export it as PDF",
      currentOnTimer: true,
    });
    expect(todayFacts({ state: "active", three }, three[0], "b", 5, "2026-12-14").currentOnTimer).toBe(false);
  });
  it("without steps (the new look) only the task itself", () => {
    const cur = { ...three[0], firstStep: "Open the website" };
    expect(todayFacts({ state: "active", three }, cur, "a", 5, "2026-12-14", false)).toMatchObject({ currentTitle: "Task a", firstStep: "" });
  });
});

describe("buildStartConfig", () => {
  const on = { ...DEFAULT_GUARD_PREFS, enabled: true, startNudge: { ...DEFAULT_GUARD_PREFS.startNudge, enabled: true } };
  const f = todayFacts(null, null, null, 0, "");
  it("builds the payload", () => {
    expect(buildStartConfig(on, true, f, EMPTY_START_MEMORY, 3, " Write the DMs ")).toMatchObject({
      enabled: true,
      workStartMin: 540,
      workEndMin: 1080,
      days: [1, 2, 3, 4, 5, 6, 7],
      freshId: 3,
      focusLine: "Write the DMs",
    });
  });
  it("is off unless every switch is on", () => {
    expect(buildStartConfig(on, false, f, EMPTY_START_MEMORY, 0, "").enabled).toBe(false);
    expect(buildStartConfig({ ...on, enabled: false }, true, f, EMPTY_START_MEMORY, 0, "").enabled).toBe(false);
    expect(buildStartConfig(DEFAULT_GUARD_PREFS, true, f, EMPTY_START_MEMORY, 0, "").enabled).toBe(false);
  });
});

describe("planStartTimer", () => {
  const withMin = { ...r("b"), task: { ...r("b").task, minutes: 25 } };
  it("plans the timer", () => {
    expect(planStartTimer("time's up", "b", [withMin])).toEqual({ kind: "task", id: "b", minutes: 25, reset: true });
    expect(planStartTimer("time's up", null, [])).toEqual({ kind: "plain", reset: true });
    expect(planStartTimer("set timer", null, [])).toEqual({ kind: "plain", reset: false });
    expect(planStartTimer("paused", "b", [r("a"), withMin])).toEqual({ kind: "task", id: "b", minutes: 25, reset: false });
    expect(planStartTimer("set timer", "zzz", [r("a")])).toEqual({ kind: "none" });
  });
});

describe("nudgeKeysReady", () => {
  it("waits one second", () => {
    expect(nudgeKeysReady(1000, 1999)).toBe(false);
    expect(nudgeKeysReady(1000, 2000)).toBe(true);
  });
});
