import { describe, expect, it } from "vitest";
import {
  cleanTopic,
  groupByTopic,
  knownTopics,
  mergeTopics,
  parseTopics,
  tasksNeedingTopics,
  topicSig,
  topicUserPrompt,
  type TopicCache,
} from "./taskTopics";
import type { ListTask, ProjectRef } from "./todoistTasks";

const projects: ProjectRef[] = [
  { id: "p1", name: "Inbox" },
  { id: "p2", name: "Luxvps" },
] as ProjectRef[];
const task = (id: string, content: string, projectId = "p1") =>
  ({ id, content, projectId, priority: 1, due: null, parentId: null }) as unknown as ListTask;

describe("task topics", () => {
  it("only new or changed tasks go to Haiku", () => {
    const a = task("a", "Pay rent");
    const b = task("b", "Ship the order page", "p2");
    const cache: TopicCache = { a: { sig: topicSig(a, projects), topic: "Money" }, b: { sig: "old", topic: "Business" } };
    expect(tasksNeedingTopics([a, b, task("c", "Call mum")], projects, cache).map((t) => t.id)).toEqual(["b", "c"]);
  });

  it("the prompt lists existing topics and each task with its project", () => {
    const p = topicUserPrompt([task("a", "Pay  rent\nnow"), task("b", "Ship", "p2")], projects, ["Money"]);
    expect(p).toContain("Existing topics: Money");
    expect(p).toContain("a | Pay rent now | Inbox");
    expect(p).toContain("b | Ship | Luxvps");
  });

  it("a long title or topic is never cut inside a character", () => {
    const half = (s: string) => /\\ud[89a-f]/i.test(JSON.stringify(s));
    for (let n = 198; n < 202; n++) expect(half(topicUserPrompt([task("a", `${"x".repeat(n)}😀 more`)], projects, []))).toBe(false);
    for (let n = 17; n < 22; n++) expect(half(cleanTopic(`${"x".repeat(n)}𠮷𠮷`)!)).toBe(false);
  });

  it("topics are cleaned to one or two Title Case words", () => {
    expect(cleanTopic("business")).toBe("Business");
    expect(cleanTopic("  life & home stuff ")).toBe("Life Home");
    expect(cleanTopic("Admin!")).toBe("Admin");
    expect(cleanTopic("")).toBeNull();
    expect(cleanTopic(42)).toBeNull();
  });

  it("the reply is read only for asked ids", () => {
    const text = JSON.stringify({ tasks: [{ id: "a", topic: "money" }, { id: "zz", topic: "Other" }, { id: "b", topic: "" }] });
    expect(parseTopics(text, new Set(["a", "b"]))).toEqual({ a: "Money" });
    expect(parseTopics("not json", new Set(["a"]))).toEqual({});
  });

  it("merge keeps live tasks and drops gone ones", () => {
    const a = task("a", "Pay rent");
    const cache: TopicCache = { gone: { sig: "x", topic: "Old" } };
    const next = mergeTopics(cache, { a: "Money" }, [a], projects);
    expect(next).toEqual({ a: { sig: topicSig(a, projects), topic: "Money" } });
  });

  it("most used topics come first", () => {
    expect(knownTopics({ a: { sig: "", topic: "Admin" }, b: { sig: "", topic: "Money" }, c: { sig: "", topic: "Money" } })).toEqual(["Money", "Admin"]);
  });

  it("groups keep the day's order and put unsorted tasks last", () => {
    const t = (id: string) => ({ id });
    const topics: Record<string, string> = { a: "Business", b: "Admin", c: "Business" };
    const g = groupByTopic([t("a"), t("x"), t("b"), t("c")], (id) => topics[id] ?? null);
    expect(g.map((x) => [x.topic, x.tasks.map((y) => y.id)])).toEqual([
      ["Business", ["a", "c"]],
      ["Admin", ["b"]],
      [null, ["x"]],
    ]);
  });
});
