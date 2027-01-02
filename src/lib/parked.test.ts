import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { takeParked, withParked, type Parked } from "./parked";
import { reconcileTasks, visibleTasks } from "./taskMap";
import type { SyncedTask } from "./syncTypes";

const task = (id: string, over: Partial<SyncedTask> = {}): SyncedTask => ({
  id, text: `Task ${id}`, done: false, order: 0, updated_at: 1, deleted: false, ...over,
});

describe("something saved for later, in Focusbox's own list", () => {
  it("goes to the end, on one line", () => {
    const next = withParked([task("a", { done: true })], [{ id: "x", text: "  Call the\n  dentist " }]);
    expect(next).toEqual([
      { id: "a", text: "Task a", done: true },
      { id: "x", text: "Call the dentist", done: false },
    ]);
  });

  it("is added once, however often it is offered", () => {
    const item = { id: "x", text: "Call the dentist" };
    const once = reconcileTasks([], withParked([], [item, item])!, 5);
    expect(visibleTasks(once)).toHaveLength(1);
    expect(withParked(once, [item])).toBeNull();
  });

  it("doesn't come back after it was ticked, changed or deleted", () => {
    const item = { id: "x", text: "Call the dentist" };
    for (const now of [{ done: true }, { text: "Call Dr. Smith" }, { deleted: true }]) {
      expect(withParked([task("x", now)], [item])).toBeNull();
    }
  });

  it("nothing new means no change to save", () => {
    expect(withParked([task("a")], [])).toBeNull();
    expect(withParked([], [{ id: "x", text: " \n " }])).toBeNull();
  });
});

describe("taking over what waits behind the main window", () => {
  const item = (id: string): Parked => ({ id, text: id });

  it("is only given up there once it is on disk here, and then the rest follows", async () => {
    const steps: string[] = [];
    const keep = vi.fn(async (items: Parked[]) => {
      steps.push(`saved ${items.map((i) => i.id)}`);
      return true;
    });
    const waiting = [[item("b"), item("c")], []];
    await takeParked([item("a")], keep, async (ids) => {
      steps.push(`let go of ${ids}`);
      return waiting.shift()!;
    });
    expect(steps).toEqual(["saved a", "let go of a", "saved b,c", "let go of b,c"]);
  });

  it("stays there when it can't be saved here", async () => {
    const letGo = vi.fn(async () => []);
    await takeParked([item("a")], async () => false, letGo);
    expect(letGo).not.toHaveBeenCalled();
  });

  // Until then the list looks empty, and saving that plus one task would replace the real list.
  it("waits in App until the saved list has been read", () => {
    const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
    expect(app).toMatch(/onPark: \(waiting\) => \{\s+(\/\/.*\s+)?if \(!loaded\) return;/);
    expect(app).toMatch(/if \(!guardHeard \|\| !loaded\) return;\s+guardParked\(\[\]\)/);
  });

  it("does nothing when nothing waits", async () => {
    const keep = vi.fn(async () => true);
    await takeParked([], keep, async () => []);
    expect(keep).not.toHaveBeenCalled();
  });
});
