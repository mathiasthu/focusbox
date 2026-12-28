import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { deleteHabit, newHabit, toggleDay } from "../lib/habits";
import HabitTracker, { habitWeek } from "./HabitTracker";

describe("rolling habit weeks", () => {
  it("moves by seven local dates and stops at today", () => {
    const today = "2027-01-03";
    const current = habitWeek(today, 0);
    expect(current.range).toBe("28 Dec – 3 Jan");
    expect(current.week.map((d) => d.initial)).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
    expect(habitWeek(today, -1)).toEqual(current);
    const prior = habitWeek(today, 1);
    expect(prior.range).toBe("21 – 27 Dec 2026");
    expect(prior.week[6].key).toBe("2026-12-27");
    expect(habitWeek("2028-03-07", 1).week[6].key).toBe("2028-02-29");
  });

  const today = "2027-01-03";
  const built = new Date(2026, 11, 1).getTime();
  const done = toggleDay(toggleDay(newHabit("Study", 0, built), "2027-01-02", built), today, built);
  const pending = newHabit("Pending", 1, built);
  const deleted = deleteHabit(newHabit("Deleted", 2, built), built);
  const props = {
    habits: [done, pending, deleted, newHabit("Practice scales", 3, built)],
    today, pendingIds: new Set([pending.id]), onChange: () => {}, onRequestDelete: () => {},
  };

  it("shows only live habits and distinguishes today from earlier checks", () => {
    const html = renderToStaticMarkup(createElement(HabitTracker, { ...props, wholeDay: true }));
    expect(html).toContain("1 of 2 today");
    expect(html).toContain("28 Dec – 3 Jan");
    expect(html).toContain("This week 14%");
    expect(html).toContain("streak 2 days");
    expect(html).toContain("More actions for Practice scales");
    expect(html).not.toMatch(/Pending|Deleted/);
    expect(html.match(/role="img"/g)).toHaveLength(14);
    expect(html.match(/habit-tick--done/g)).toHaveLength(2);
    expect(html.match(/aria-current="date"/g)).toHaveLength(3);
    expect(html).toMatch(/aria-label="Next habit week" disabled/);
  });

  it("keeps classic progress and the original compact week without navigation", () => {
    const html = renderToStaticMarkup(createElement(HabitTracker, props));
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('class="habit__week"');
    expect(html).not.toContain("habit-period");
  });

  it("can add the first habit without empty date columns", () => {
    const html = renderToStaticMarkup(createElement(HabitTracker, { ...props, wholeDay: true, habits: [] }));
    expect(html).toContain("No habits yet");
    expect(html).toContain('aria-label="Add a habit"');
    expect(html).not.toContain("habit-period");
  });
});
