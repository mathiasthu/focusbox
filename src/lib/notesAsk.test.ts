import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorState } from "@tiptap/pm/state";
import { Node as PMNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { FocusedLine } from "./focusedLineExtension";
import { addLinesToNotes } from "./notesAsk";

const schema = getSchema([StarterKit.configure({ link: false }), FocusedLine]);
const p = (text = "") => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });

function fake(...content: object[]) {
  const ed = {
    schema,
    state: EditorState.create({ doc: PMNode.fromJSON(schema, { type: "doc", content }) }),
    view: {
      dispatch(tr: Parameters<EditorState["apply"]>[0]) {
        ed.state = ed.state.apply(tr);
      },
      nodeDOM: () => null,
    },
  };
  return ed;
}
const add = (e: ReturnType<typeof fake>, ...lines: string[]) => addLinesToNotes(e as unknown as Editor, lines);
const shape = (e: ReturnType<typeof fake>) => {
  const out: string[] = [];
  e.state.doc.forEach((n) => out.push(`${n.type.name}:${n.textContent}`));
  return out;
};

describe("addLinesToNotes", () => {
  it("adds bullets at the end, in place of the trailing empty line, and takes them back", () => {
    const e = fake(p("mine"), p());
    const undo = add(e, "Balance funds", "  ", "Gym ")!;
    expect(shape(e)).toEqual(["paragraph:mine", "bulletList:Balance fundsGym"]);
    expect(undo()).toBe(true);
    expect(shape(e)).toEqual(["paragraph:mine"]);
    expect(undo()).toBe(false);
  });

  it("works in empty notes, and undo leaves an empty line", () => {
    const e = fake(p());
    const undo = add(e, "One")!;
    expect(shape(e)).toEqual(["bulletList:One"]);
    expect(undo()).toBe(true);
    expect(shape(e)).toEqual(["paragraph:"]);
  });

  it("leaves a list that was edited since, and removes only its own of two equal lists", () => {
    const e = fake(p("mine"));
    const undo = add(e, "One")!;
    e.view.dispatch(e.state.tr.insertText("x", e.state.doc.content.size - 3));
    expect(undo()).toBe(false);
    const f = fake(p("mine"));
    add(f, "One");
    const second = add(f, "One")!;
    expect(second()).toBe(true);
    expect(shape(f)).toEqual(["paragraph:mine", "bulletList:One"]);
  });

  it("returns null when there is nothing to add", () => {
    const e = fake(p("mine"));
    expect(add(e, " ")).toBeNull();
    expect(shape(e)).toEqual(["paragraph:mine"]);
  });
});
