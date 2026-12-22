import { describe, expect, it } from "vitest";
import { stillOpen, taskSignature } from "./useToday";
import type { TodayTask } from "../lib/todayRank";

const t = (id: string, p: Partial<TodayTask> = {}): TodayTask => ({
  id,
  content: id,
  project: "Inbox",
  priority: 1,
  due: "2026-12-14",
  deadline: null,
  labels: [],
  minutes: null,
  parentId: null,
  ...p,
});

describe("a Done that comes after an hour of work", () => {
  it("goes out only for the task that was started", () => {
    expect(stillOpen([t("a"), t("b")], t("a"))).toBe(true);
    expect(stillOpen([t("b")], t("a"))).toBe(false); // ticked on the phone
    expect(stillOpen([t("a", { due: "2026-12-15" })], t("a"))).toBe(false); // repeats: already moved on to tomorrow
  });
});

describe("taskSignature: re-rank only when the list changed", () => {
  it("is the same for the same tasks on the same day", () => {
    expect(taskSignature([t("a"), t("b")], "2026-12-14")).toBe(taskSignature([t("a"), t("b")], "2026-12-14"));
  });
  it("changes with a new task, an edit, a new priority or a new day", () => {
    const base = taskSignature([t("a")], "2026-12-14");
    expect(taskSignature([t("a"), t("b")], "2026-12-14")).not.toBe(base);
    expect(taskSignature([t("a", { content: "edited" })], "2026-12-14")).not.toBe(base);
    expect(taskSignature([t("a", { priority: 4 })], "2026-12-14")).not.toBe(base);
    expect(taskSignature([t("a")], "2026-12-15")).not.toBe(base);
  });
});
