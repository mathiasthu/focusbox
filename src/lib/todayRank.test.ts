import { describe, expect, it } from "vitest";
import {
  clipWords,
  daysBetween,
  eligible,
  hiddenToday,
  localRank,
  localReason,
  signals,
  skipTask,
  tier,
  todaySource,
  waitingPerson,
  wordCount,
  type FirstProjects,
  type TodayTask,
} from "./todayRank";
import { oldFirstProjects } from "./oldBuiltIns";

/** The two that were built in until v0.2.81, as they move into his list. */
const HIS = oldFirstProjects([{ project: "Luxvps" }])!;
const MINE: FirstProjects = { names: ["Studio"], why: "Goes first" };

const TODAY = "2026-12-11";

let n = 0;
function task(p: Partial<TodayTask> = {}): TodayTask {
  n++;
  return {
    id: `t${n}`,
    content: `Task ${n}`,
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

const ids = (tasks: { task: TodayTask }[]) => tasks.map((r) => r.task.id);

describe("daysBetween", () => {
  it("counts calendar days, across month and DST changes", () => {
    expect(daysBetween("2026-12-10", "2026-12-11")).toBe(1);
    expect(daysBetween("2026-12-11", "2026-12-10")).toBe(-1);
    expect(daysBetween("2026-02-28", "2026-03-01")).toBe(1);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(daysBetween("junk", TODAY)).toBe(0);
  });
});

describe("eligible", () => {
  it("skips parked and claude-done labels and the Ideas project", () => {
    const keep = task();
    const list = [
      keep,
      task({ labels: ["parked"] }),
      task({ labels: ["Claude-Done"] }),
      task({ project: "Ideas" }),
      task({ project: " ideas " }),
      task({ content: "   " }),
    ];
    expect(eligible(list)).toEqual([keep]);
  });
});

describe("waitingPerson", () => {
  it("finds a capitalised name after for/to/with", () => {
    expect(waitingPerson("Book a table for Sam's birthday")).toBe("Sam");
    expect(waitingPerson("Send the deck to Alex")).toBe("Alex");
    expect(waitingPerson("Call with Kim")).toBe("Kim");
  });
  it("ignores weekdays, months, lower-case words and project names", () => {
    expect(waitingPerson("Plan for Monday")).toBeNull();
    expect(waitingPerson("Move to December")).toBeNull();
    expect(waitingPerson("write for the blog")).toBeNull();
    expect(waitingPerson("Prepare Acme for Acme launch", new Set(["acme"]))).toBeNull();
  });
});

describe("todaySource: Todoist's Today set", () => {
  it("keeps tasks due today or overdue and drops future and undated ones", () => {
    const today = task({ due: TODAY });
    const overdue = task({ due: "2026-12-01" });
    const future = task({ due: "2026-12-12", priority: 4 });
    const undated = task({ project: "Luxvps", priority: 4 });
    expect(todaySource([future, today, undated, overdue], TODAY).map((t) => t.id)).toEqual([today.id, overdue.id]);
  });

  it("falls back to undated tasks only when nothing is due today or overdue", () => {
    const future = task({ due: "2026-12-12" });
    const undated = task();
    expect(todaySource([future, undated], TODAY).map((t) => t.id)).toEqual([undated.id]);
  });

  it("applies the label and project rules first, and counts what they hide today", () => {
    const hidden = task({ due: TODAY, labels: ["claude-done"] });
    const ideas = task({ due: TODAY, project: "Ideas" });
    const hiddenLater = task({ due: "2026-12-20", labels: ["parked"] });
    const shown = task({ due: TODAY });
    expect(todaySource([hidden, ideas, hiddenLater, shown], TODAY).map((t) => t.id)).toEqual([shown.id]);
    expect(hiddenToday([hidden, ideas, hiddenLater, shown], TODAY).map((t) => t.id)).toEqual([hidden.id, ideas.id]);
  });
});

describe("localRank: the order (14 Dec 2026)", () => {
  it("deadline or money at risk beats someone waiting", () => {
    const waiting = task({ content: "Send the slides to Sam" });
    const deadline = task({ deadline: "2026-12-13" });
    expect(ids(localRank([waiting, deadline], TODAY))).toEqual([deadline.id, waiting.id]);
  });

  it("money at risk only counts when it is due by tomorrow", () => {
    const later = task({ content: "Renew the domain", due: "2027-03-01", priority: 4 });
    const now = task({ content: "Pay the invoice", due: TODAY });
    const p1 = task({ priority: 4, due: TODAY });
    const r = ids(localRank([later, p1, now], TODAY));
    expect(r).toEqual([now.id, p1.id]);
    expect(signals(later, TODAY).risk).toBe(false);
  });

  it("a deadline far away is not a risk", () => {
    const far = task({ deadline: "2027-01-30" });
    const p1 = task({ priority: 4 });
    expect(ids(localRank([far, p1], TODAY))).toEqual([p1.id, far.id]);
  });

  it("someone waiting beats a project that goes first", () => {
    const money = task({ project: "Luxvps", priority: 4 });
    const waiting = task({ content: "Reply to the landlord" });
    expect(ids(localRank([money, waiting], TODAY, [], HIS))).toEqual([waiting.id, money.id]);
  });

  it("priority beats a project that goes first", () => {
    const p1 = task({ priority: 4 });
    const money = task({ project: "Momentum Minds", priority: 3 });
    expect(ids(localRank([money, p1], TODAY, [], HIS))).toEqual([p1.id, money.id]);
  });

  it("a project that goes first breaks a tie inside one priority", () => {
    const plain = task({ priority: 4 });
    const money = task({ project: "Luxvps", priority: 4 });
    expect(ids(localRank([plain, money], TODAY, [], HIS))).toEqual([money.id, plain.id]);
    const studio = task({ project: " studio ", priority: 4 });
    expect(ids(localRank([plain, studio], TODAY, [], MINE))).toEqual([studio.id, plain.id]);
  });

  it("without such a list no project goes first, whatever it is called", () => {
    const plain = task({ priority: 4, due: TODAY });
    const money = task({ project: "Luxvps", priority: 4, due: TODAY });
    const r = localRank([plain, money], TODAY);
    expect(ids(r)).toEqual([plain.id, money.id]);
    expect(r[1].reason).toBe("P1 · Due today");
  });

  it("puts each task on its rule level: at risk, waiting, then P1 to P4", () => {
    const risk = task({ deadline: TODAY, priority: 1 });
    const waiting = task({ content: "Reply to the landlord", priority: 1 });
    const p1 = task({ priority: 4, project: "Luxvps" });
    const p4 = task({ priority: 1 });
    expect([risk, waiting, p1, p4].map((t) => tier(signals(t, TODAY)))).toEqual([0, 1, 2, 5]);
  });

  it("P1 > P2 > P3 > P4", () => {
    const p4 = task({ priority: 1 });
    const p2 = task({ priority: 3 });
    const p1 = task({ priority: 4 });
    const p3 = task({ priority: 2 });
    expect(ids(localRank([p4, p2, p1, p3], TODAY))).toEqual([p1.id, p2.id, p3.id, p4.id]);
  });

  it("then the longest overdue first", () => {
    const one = task({ due: "2026-12-10" });
    const ten = task({ due: "2026-12-01" });
    const future = task({ due: "2026-12-20" });
    const none = task();
    // Future and undated tasks aren't in the Today set at all.
    expect(ids(localRank([future, one, none, ten], TODAY))).toEqual([ten.id, one.id]);
  });

  it("keeps Todoist's order on a full tie", () => {
    const a = task();
    const b = task();
    const c = task();
    expect(ids(localRank([a, b, c], TODAY))).toEqual([a.id, b.id, c.id]);
  });

  it("drops ineligible tasks", () => {
    const a = task({ labels: ["parked"], priority: 4 });
    const b = task();
    expect(ids(localRank([a, b], TODAY))).toEqual([b.id]);
  });
});

describe("skip", () => {
  it("moves a skipped task to the end, in skip order, without dropping it", () => {
    const a = task({ priority: 4 });
    const b = task({ priority: 3 });
    const c = task({ priority: 2 });
    let skipped = skipTask([], a.id);
    expect(ids(localRank([a, b, c], TODAY, skipped))).toEqual([b.id, c.id, a.id]);
    skipped = skipTask(skipped, b.id);
    expect(ids(localRank([a, b, c], TODAY, skipped))).toEqual([c.id, a.id, b.id]);
    // Skipping again moves it behind the others again.
    skipped = skipTask(skipped, a.id);
    expect(skipped).toEqual([b.id, a.id]);
  });
});

describe("reasons", () => {
  it("matches the approved example", () => {
    const t = task({ content: "Send the slides to Sam", due: "2026-12-10", minutes: 5 });
    expect(localReason(t, signals(t, TODAY))).toBe("Sam is waiting on it · 1 day overdue · 5 min");
  });

  it("says why for deadlines, money and priority", () => {
    const d = task({ deadline: TODAY });
    expect(localReason(d, signals(d, TODAY))).toBe("Deadline today");
    const m = task({ project: "Luxvps", priority: 4 });
    expect(localReason(m, signals(m, TODAY, undefined, HIS), HIS.why)).toBe("P1 · Makes money (Luxvps)");
    const s = task({ project: "Studio", priority: 4 });
    expect(localReason(s, signals(s, TODAY, undefined, MINE), MINE.why)).toBe("P1 · Goes first (Studio)");
    const plain = task({ due: TODAY });
    expect(localReason(plain, signals(plain, TODAY))).toBe("Due today");
    const none = task();
    expect(localReason(none, signals(none, TODAY))).toBe("Next in your list");
  });

  it("never runs past 12 words", () => {
    const t = task({
      content: "Pay the invoice for Sam",
      due: "2026-11-01",
      deadline: "2026-12-12",
      project: "Luxvps",
      priority: 4,
      minutes: 45,
    });
    for (const r of localRank([t], TODAY, [], HIS)) expect(wordCount(r.reason)).toBeLessThanOrEqual(12);
  });

  it("clipWords counts words, not separators, and drops a trailing separator", () => {
    expect(clipWords("a · b · c", 2)).toBe("a · b");
    expect(clipWords("one two three four", 3)).toBe("one two three");
    expect(wordCount("Sam is waiting on it · 1 day overdue · 5 min")).toBe(10);
  });
});
