// A note that comes from another device (or another tab) goes into the open editor.
//
// It goes in at once, also while the cursor is in the notes. Waiting until the editor lost focus
// lost text: the app already counted the new note as received, the screen still showed the old
// one, and the next key press sent the old one out over it.
import type { Editor } from "@tiptap/react";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import type { NotesDoc } from "./store";

/**
 * Can this version show the whole document? One element it doesn't know (a newer version wrote
 * it) makes the editor open empty, and the next key press would save that empty page over the
 * notes. Only what the editor itself trips over counts, so notes that open today still do.
 */
export function canShow(schema: Schema, doc: NotesDoc): boolean {
  if (doc == null) return true;
  try {
    schema.nodeFromJSON(doc);
    return true;
  } catch {
    return false;
  }
}

type Json = { type?: string; text?: string; content?: Json[] };

/** The words of a document this version can't show, one paragraph per line: to read, never to save. */
export function plainDoc(doc: NotesDoc): Record<string, unknown> {
  const lines: string[] = [];
  const walk = (n: Json) => {
    const own = (n.content ?? []).map((c) => c.text ?? "").join("");
    if (own.trim()) lines.push(own);
    for (const c of n.content ?? []) if (c.text === undefined) walk(c);
  };
  walk((doc ?? {}) as Json);
  return {
    type: "doc",
    content: lines.length
      ? lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }))
      : [{ type: "paragraph" }],
  };
}

/**
 * Show `doc` in the editor in place of what it shows now, without taking or losing the cursor.
 * Returns false when that can't be done right now: a character is being composed (an accent, or a
 * word in Japanese), and changing the text under it would garble it.
 */
export function takeDoc(editor: Pick<Editor, "schema" | "state" | "view">, doc: NotesDoc): boolean {
  const { schema, state, view } = editor;
  if (doc && view.composing) return false;
  const next = doc ? schema.nodeFromJSON(doc) : schema.topNodeType.createAndFill();
  const tr = next && replaceDoc(state, next);
  if (tr) view.dispatch(tr);
  return true;
}

/**
 * Change only the part that differs, so the scroll position and the cursor stay where they are.
 * Not part of Undo (Cmd+Z takes back what was typed here, not what another device wrote) and not
 * reported as an edit. Null when both are the same.
 */
export function replaceDoc(state: EditorState, next: PMNode): Transaction | null {
  const old = state.doc;
  const from = old.content.findDiffStart(next.content);
  if (from === null) return null;
  let { a: oldEnd, b: newEnd } = old.content.findDiffEnd(next.content)!;
  // Repeated text ("aa" to "aaa") makes the two searches run past each other.
  const overlap = from - Math.min(oldEnd, newEnd);
  if (overlap > 0) {
    oldEnd += overlap;
    newEnd += overlap;
  }
  let tr = state.tr;
  try {
    tr.replace(from, oldEnd, next.slice(from, newEnd));
  } catch {
    /* the part doesn't fit by itself: the whole text goes in below */
  }
  if (!tr.doc.eq(next)) tr = state.tr.replaceWith(0, old.content.size, next.content);

  // A cursor on the edge of the change counts as in it: the line it stands in may have moved.
  const place = (pos: number) =>
    pos < from || pos > oldEnd ? tr.mapping.map(pos) : (sameLine(old, tr.doc, pos, from, newEnd) ?? tr.mapping.map(pos));
  const { anchor, head } = state.selection;
  const to = tr.doc.resolve(Math.min(place(head), tr.doc.content.size));
  const start = tr.doc.resolve(Math.min(place(anchor), tr.doc.content.size));
  // Marked text stays marked only when it is still the same text: the next key replaces it.
  const same =
    state.selection instanceof TextSelection &&
    words(old, anchor, head) === words(tr.doc, start.pos, to.pos);
  tr.setSelection(same ? TextSelection.between(start, to) : Selection.near(to));
  return tr.setMeta("addToHistory", false).setMeta("preventUpdate", true);
}

const words = (doc: PMNode, a: number, b: number) => doc.textBetween(Math.min(a, b), Math.max(a, b), "\n");

/** A line's words with one character for everything that isn't text, so places in it add up. */
const lineText = (n: PMNode) => n.textBetween(0, n.content.size, "", "\ufffc");

/**
 * The cursor stood in the part that was replaced. Find its line again between `from` and `to` in
 * the new text (the line that shares most of its beginning and end) and the same spot in it.
 */
function sameLine(old: PMNode, next: PMNode, pos: number, from: number, to: number): number | null {
  const $pos = old.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const line = lineText($pos.parent);
  const at = $pos.parentOffset;
  const left = line.length - at;
  // Counted from the start of the change, to choose between lines that say the same.
  let nth = 0;
  old.nodesBetween(from, pos, (n, p) => void (n.isTextblock && p < $pos.before() && nth++));
  let best: { score: number; off: number; pos: number } | null = null;
  let i = 0;
  next.nodesBetween(Math.min(from, next.content.size), Math.min(to, next.content.size), (n, p) => {
    if (!n.isTextblock) return;
    const text = lineText(n);
    const most = Math.min(line.length, text.length);
    let head = 0;
    while (head < most && line[head] === text[head]) head++;
    let tail = 0;
    while (tail < most - head && line[line.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
    // An empty line looks like another empty line, and like no line with words.
    const score = line === text ? line.length + 1 : head + tail;
    const off = Math.abs(i++ - nth);
    if (!best || score > best.score || (score === best.score && off < best.off)) {
      const spot = !score ? Math.min(at, text.length) : left <= tail ? text.length - left : at <= head ? at : head;
      best = { score, off, pos: p + 1 + spot };
    }
  });
  return (best as { pos: number } | null)?.pos ?? null;
}
