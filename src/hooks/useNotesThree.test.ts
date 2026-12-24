import { describe, expect, it, vi } from "vitest";
import { stepsByTask } from "./useNotesThree";
import type { ClaudeReply } from "../lib/todayBridge";
import type { TodayTask } from "../lib/todayRank";

const t = (id: string, content: string, project: string): TodayTask => ({
  id,
  content,
  project,
  priority: 4,
  due: "2026-12-24",
  deadline: null,
  labels: [],
  minutes: null,
  parentId: null,
});
const TASKS = [t("a", "Pay the printer", "Shared"), t("b", "Call the bank", "Private"), t("c", "Book the dentist", "Home")];
const steps = (id: string, ...s: string[]): ClaudeReply => ({
  stopReason: "end_turn",
  text: JSON.stringify({ tasks: [{ id, steps: s }] }),
});
const idIn = (user: string) => user.split("\n")[1].split(" | ")[0];

describe("small steps for Today's 3: one request per task", () => {
  it("no request holds another task's title or project", async () => {
    const claude = vi.fn(async (_m: string, _s: string, user: string) => steps(idIn(user), "Open it", "Do it"));
    const out = await stepsByTask({ claude }, TASKS);
    expect(claude).toHaveBeenCalledTimes(3);
    claude.mock.calls.forEach(([, system, user], i) => {
      expect(user).toContain(TASKS[i].content);
      for (const other of TASKS.filter((x) => x !== TASKS[i])) {
        expect(system + user).not.toContain(other.content);
        expect(system + user).not.toContain(other.project);
      }
    });
    expect([...out]).toEqual([["a", ["Open it", "Do it"]], ["b", ["Open it", "Do it"]], ["c", ["Open it", "Do it"]]]);
  });

  it("the answer for one task can't set the steps of another", async () => {
    const claude = async (_m: string, _s: string, user: string) =>
      idIn(user) === "a"
        ? { stopReason: "end_turn", text: JSON.stringify({ tasks: [{ id: "b", steps: ["One", "Two"] }, { id: "a", steps: ["Three", "Four"] }] }) }
        : steps("nobody", "Five", "Six");
    expect([...(await stepsByTask({ claude }, TASKS))]).toEqual([["a", ["Three", "Four"]]]);
  });

  it("one that fails, is refused, is cut off or never answers leaves only its own task without steps", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const four = [...TASKS, t("d", "Water the plants", "Home")];
    const claude = (_m: string, _s: string, user: string): Promise<ClaudeReply> => {
      const id = idIn(user);
      if (id === "a") return Promise.reject("rate_limited");
      if (id === "b") return Promise.resolve({ ...steps("b", "One", "Two"), stopReason: "refusal" });
      if (id === "c") return new Promise(() => {});
      return Promise.resolve(steps("d", "Fill the can", "Water them"));
    };
    expect([...(await stepsByTask({ claude }, four, 20))]).toEqual([["d", ["Fill the can", "Water them"]]]);
    warn.mockRestore();
  });

  it("they go out side by side, so three tasks wait no longer than one", async () => {
    let open = 0;
    let most = 0;
    const claude = async (_m: string, _s: string, user: string) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return steps(idIn(user), "One", "Two");
    };
    await stepsByTask({ claude }, TASKS);
    expect(most).toBe(3);
  });
});
