// Ask Focusbox writing to the notes: only when the user asks for it in the chat.
// Adds a bullet list at the end of the notes as one transaction (one Cmd+Z takes it back)
// and hands out an undo that removes exactly that list, as long as it hasn't been edited.
import type { Editor } from "@tiptap/react";
import { Node as PMNode } from "@tiptap/pm/model";

type NotesEditor = Pick<Editor, "schema" | "state" | "view">;

/** Returns the undo (false when the list was changed or removed since), or null when nothing was added. */
export function addLinesToNotes(editor: NotesEditor, lines: string[]): (() => boolean) | null {
  const clean = lines.map((l) => l.trim()).filter(Boolean);
  if (clean.length === 0) return null;
  try {
    const list = PMNode.fromJSON(editor.schema, {
      type: "bulletList",
      content: clean.map((text) => ({
        type: "listItem",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      })),
    });
    const { doc } = editor.state;
    const end = doc.content.size;
    // The notes usually end in an empty line: the list takes its place, so no gap builds up.
    const last = doc.lastChild;
    const from = last?.type.name === "paragraph" && last.content.size === 0 ? end - last.nodeSize : end;
    editor.view.dispatch(editor.state.tr.replaceWith(from, end, list));
    const dom = editor.view.nodeDOM(from);
    if (dom && "scrollIntoView" in dom) (dom as HTMLElement).scrollIntoView({ block: "nearest" });
    return () => removeList(editor, list);
  } catch (e) {
    console.error("Focusbox: couldn't add to the notes", e);
    return null;
  }
}

function removeList(editor: NotesEditor, list: PMNode): boolean {
  const { doc, tr } = editor.state;
  let at = -1;
  doc.forEach((node, pos) => {
    if (node.eq(list)) at = pos; // the last match: it was added at the end
  });
  if (at < 0) return false;
  const to = at + list.nodeSize;
  // A document can't be empty, so an only child makes way for an empty line.
  if (doc.childCount === 1) tr.replaceWith(at, to, editor.schema.nodes.paragraph.create());
  else tr.delete(at, to);
  editor.view.dispatch(tr);
  return true;
}
