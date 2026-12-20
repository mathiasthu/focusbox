import { expect, test } from "vitest";
import { mockBridge } from "./todayMock";

test("a new subtask belongs to the selected task and inherits the project", async () => {
  const [id] = await mockBridge.createSubtasks("l3", [{ content: "Draft outline", minutes: null, requestId: "one" }]);
  expect((await mockBridge.listTasks()).tasks.find(t => t.id === id)).toMatchObject({
    content: "Draft outline", parentId: "l3", projectId: "pr2",
  });
});

test("comment retries do not duplicate or leak across tasks", async () => {
  const first = await mockBridge.addComment("l1", "Call at noon", "request-one");
  expect(await mockBridge.addComment("l1", "Call at noon", "request-one")).toEqual(first);
  expect(await mockBridge.comments("l1")).toEqual([first]);
  expect(await mockBridge.comments("l2")).toEqual([]);
});

test("a date with a time survives save and reload", async () => {
  await mockBridge.updateTask("l2", { dueString: "2027-01-05 16:45" }, "date");
  expect((await mockBridge.listTasks()).tasks.find(t => t.id === "l2")?.due?.date).toBe("2027-01-05T16:45:00");
});
