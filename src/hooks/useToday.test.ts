import { describe, expect, it } from "vitest";
import { taskSignature, withPromoted } from "./useToday";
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

describe("withPromoted: a task picked from the list goes first", () => {
  const list = ["a", "b", "c"].map((id) => ({ task: { id } }));
  it("moves it to the front and keeps the rest in order", () => {
    expect(withPromoted(list, "c").map((r) => r.task.id)).toEqual(["c", "a", "b"]);
  });
  it("leaves the list alone when the id is gone or missing", () => {
    expect(withPromoted(list, "zzz")).toBe(list);
    expect(withPromoted(list, null)).toBe(list);
  });
});
