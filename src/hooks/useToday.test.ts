import { describe, expect, it } from "vitest";
import { ASK_AGAIN_MS, needsRanking, paidForNothing, RETRY_MS, stillOpen, taskSignature } from "./useToday";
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

describe("when Claude is asked to rank again", () => {
  const now = 1_800_000_000_000;

  it("a good ranking stays until the tasks change", () => {
    const last = { sig: "s", uselessAt: null };
    expect(needsRanking(last, "s", now, false)).toBe(false);
    expect(needsRanking(last, "s", now, true)).toBe(false); // a reload by hand: nothing changed, nothing to pay for
    expect(needsRanking(last, "other", now, false)).toBe(true);
  });

  it("a useless answer counts as asked: again only for new tasks, a reload by hand, or after an hour", () => {
    const last = { sig: "s", uselessAt: now };
    expect(needsRanking(last, "s", now + 5_000, false)).toBe(false);
    expect(needsRanking(last, "s", now + ASK_AGAIN_MS - 1, false)).toBe(false);
    expect(needsRanking(last, "s", now + ASK_AGAIN_MS, false)).toBe(true);
    expect(needsRanking(last, "s", now + 5_000, true)).toBe(true);
    expect(needsRanking(last, "other", now + 5_000, false)).toBe(true);
    expect(needsRanking(last, "s", now - 60_000, false)).toBe(true); // the clock was set back
  });

  it("a failing calendar for an hour: one paid answer instead of one per retry", () => {
    let last: { sig: string; uselessAt: number | null } = { sig: "", uselessAt: null };
    let asked = 0;
    for (let at = now, i = 0; at < now + 3_600_000; at += RETRY_MS[Math.min(i++, RETRY_MS.length - 1)]) {
      if (!needsRanking(last, "s", at, false)) continue;
      asked++;
      last = { sig: "s", uselessAt: at };
    }
    expect(asked).toBe(1);
  });

  it("only an answer that came back is paid for: with no answer, the next load asks", () => {
    expect(paidForNothing("bad_response")).toBe(true);
    for (const code of ["offline", "timeout", "rate_limited", "auth", "no_key", "bad_request:x", "http_500"]) expect(paidForNothing(code)).toBe(false);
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
