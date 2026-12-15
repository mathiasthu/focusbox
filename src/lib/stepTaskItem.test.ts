import { describe, expect, it } from "vitest";
import { commands, getAttributesFromExtensions, getSchema, resolveExtensions, type AnyExtension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { Node as PMNode } from "@tiptap/pm/model";
import { StepTaskItem } from "./stepTaskItem";

// Tiptap's own Enter command (splitListItem), run over a plain ProseMirror state: no DOM needed.
const extensions: AnyExtension[] = [StarterKit.configure({ link: false }), TaskList, StepTaskItem.configure({ nested: true })];
const schema = getSchema(extensions);

function enterAt(ids: (string | null)[], offsetInText: number, checked = false) {
  const items = ids.map((id, i) => ({
    type: "taskItem",
    attrs: { checked, todoistId: id },
    content: [{ type: "paragraph", content: [{ type: "text", text: `step ${i}` }] }],
  }));
  const doc = PMNode.fromJSON(schema, { type: "doc", content: [{ type: "taskList", content: items }] });
  let state = EditorState.create({ doc });
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3 + offsetInText)));
  const editor = { extensionManager: { attributes: getAttributesFromExtensions(resolveExtensions(extensions)), splittableMarks: [] } };
  const tr = state.tr;
  const ok = commands.splitListItem("taskItem")({ tr, state, dispatch: () => undefined, editor } as never);
  expect(ok).toBe(true);
  state = state.apply(tr);
  return ((state.doc.toJSON().content as any[])[0].content as any[]).map((i) => ({
    id: i.attrs.todoistId as string | null,
    checked: i.attrs.checked as boolean,
    text: (i.content?.[0]?.content?.[0]?.text as string | undefined) ?? "",
  }));
}

describe("Enter in a step", () => {
  it("at the end: the text keeps the id, the new empty line has none", () => {
    expect(enterAt(["a"], 6)).toEqual([{ id: "a", checked: false, text: "step 0" }, { id: null, checked: false, text: "" }]);
  });
  it("at the start: the id stays with the line that holds the text", () => {
    expect(enterAt(["a"], 0)).toEqual([{ id: null, checked: false, text: "" }, { id: "a", checked: false, text: "step 0" }]);
  });
  it("at the start of a ticked step: tick and id both stay with the text", () => {
    expect(enterAt(["a"], 0, true)).toEqual([{ id: null, checked: false, text: "" }, { id: "a", checked: true, text: "step 0" }]);
  });
  it("in the middle: the first half keeps the id", () => {
    expect(enterAt(["a"], 2)).toEqual([{ id: "a", checked: false, text: "st" }, { id: null, checked: false, text: "ep 0" }]);
  });
});
