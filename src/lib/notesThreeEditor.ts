// Today's 3 in Notes: the part that touches the live editor.
// The deciding is in notesThree.ts (pure, tested); this only applies it.
import type { Editor } from "@tiptap/react";
import { Node as PMNode } from "@tiptap/pm/model";
import { locateTask, type Plan, type TaskLine } from "./notesThree";

/** Start position of the top-level child number `index`. */
function topOffset(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index && i < doc.childCount; i++) pos += doc.child(i).nodeSize;
  return pos;
}

/**
 * Put a plan into the notes as ONE transaction, so a single Cmd+Z takes the whole insert
 * back. Nothing is moved or rewritten: the nodes are only inserted. Does not take focus.
 * Returns false when there was nothing to do or the nodes didn't fit the editor's schema.
 */
export function applyPlan(editor: Editor, plan: Plan): boolean {
  if (plan.kind === "none") return false;
  try {
    const schema = editor.schema;
    const doc = editor.state.doc;
    if (plan.kind === "insert") {
      if (plan.at > doc.childCount) return false;
      const nodes = plan.nodes.map((n) => PMNode.fromJSON(schema, n));
      editor.view.dispatch(editor.state.tr.insert(topOffset(doc, plan.at), nodes));
      return true;
    }
    const list = plan.listIndex < doc.childCount ? doc.child(plan.listIndex) : null;
    if (!list || list.type.name !== "bulletList") return false;
    const items = plan.items.map((n) => PMNode.fromJSON(schema, n));
    const end = topOffset(doc, plan.listIndex) + list.nodeSize - 1;
    editor.view.dispatch(editor.state.tr.insert(end, items));
    return true;
  } catch (e) {
    console.error("Focusbox: couldn't add Today's 3 to the notes", e);
    return false;
  }
}

/** What a step needs to find its checklist line again. */
export interface StepIdEntry {
  title: string;
  steps: { text: string; id: string | null }[];
}

/**
 * Write Todoist subtask ids into the checklist lines that applyPlan inserted without them.
 * A line is matched by its bullet's title and its exact text, each line once. One
 * transaction kept out of the undo history, so Cmd+Z still removes the insert in one step.
 * Returns the ids now attached (with whether their line is already ticked) and the ids
 * whose line could not be found (edited or deleted meanwhile).
 */
export function attachStepIds(
  editor: Editor,
  heading: string,
  entries: StepIdEntry[],
): { attached: { id: string; checked: boolean }[]; leftover: string[] } {
  const attached: { id: string; checked: boolean }[] = [];
  const leftover: string[] = [];
  const doc = editor.state.doc;
  const tr = editor.state.tr;
  const claimed = new Set<number>();
  for (const entry of entries) {
    const wanted = entry.steps.filter((s): s is { text: string; id: string } => !!s.id);
    const loc = locateTask(editor.getJSON(), heading, entry.title);
    if (!loc || loc.listIndex >= doc.childCount || loc.itemIndex >= doc.child(loc.listIndex).childCount) {
      for (const w of wanted) leftover.push(w.id);
      continue;
    }
    const list = doc.child(loc.listIndex);
    let itemStart = topOffset(doc, loc.listIndex) + 1;
    for (let i = 0; i < loc.itemIndex; i++) itemStart += list.child(i).nodeSize;
    const itemEnd = itemStart + list.child(loc.itemIndex).nodeSize;
    const slots: { pos: number; node: PMNode }[] = [];
    doc.nodesBetween(itemStart, itemEnd, (n, pos) => {
      if (n.type.name === "taskItem" && !n.attrs.todoistId) slots.push({ pos, node: n });
    });
    for (const w of wanted) {
      const slot = slots.find((s) => !claimed.has(s.pos) && s.node.textContent === w.text);
      if (!slot) {
        leftover.push(w.id);
        continue;
      }
      claimed.add(slot.pos);
      tr.setNodeMarkup(slot.pos, undefined, { ...slot.node.attrs, todoistId: w.id });
      attached.push({ id: w.id, checked: slot.node.attrs.checked === true });
    }
  }
  if (attached.length) editor.view.dispatch(tr.setMeta("addToHistory", false));
  return { attached, leftover };
}

/**
 * Show a doc that arrived from outside (sync) in the editor, unless the user is typing in it
 * (their version wins then). `onApplied` runs only when the editor really took the doc, so
 * callers can move their baseline to what the editor shows and to nothing else.
 */
export function applyExternalDoc(
  editor: {
    isFocused: boolean;
    isEmpty: boolean;
    getJSON(): unknown;
    commands: { setContent(c: never, o?: { emitUpdate?: boolean }): unknown };
  },
  doc: unknown,
  onApplied?: (doc: unknown) => void,
): boolean {
  if (editor.isFocused) return false;
  const incoming = doc == null ? null : JSON.stringify(doc);
  const current = editor.isEmpty ? null : JSON.stringify(editor.getJSON());
  if (incoming === current) return false;
  editor.commands.setContent((doc ?? "") as never, { emitUpdate: false });
  onApplied?.(doc);
  return true;
}

/** The end of the last text line inside a bullet (its last step, or its own line); -1 if none. */
export function cursorPos(doc: PMNode, loc: TaskLine): number {
  if (loc.listIndex >= doc.childCount) return -1;
  const list = doc.child(loc.listIndex);
  if (loc.itemIndex >= list.childCount) return -1;
  let itemStart = topOffset(doc, loc.listIndex) + 1;
  for (let i = 0; i < loc.itemIndex; i++) itemStart += list.child(i).nodeSize;
  const itemEnd = itemStart + list.child(loc.itemIndex).nodeSize;
  let cursor = -1;
  doc.nodesBetween(itemStart, itemEnd, (n, pos) => {
    if (n.isTextblock) cursor = pos + n.nodeSize - 1;
  });
  return cursor;
}

function typingElsewhere(): boolean {
  const a = document.activeElement as HTMLElement | null;
  if (!a) return false;
  if (a.closest?.(".ProseMirror")) return false;
  return a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable;
}

/**
 * Scroll to a task's bullet in today's block and put the cursor at the end of its last
 * step (or at the end of the task's own line when it has none). Adds nothing. The editor
 * takes keyboard focus unless the user is typing in another field.
 */
export function jumpToTask(editor: Editor, heading: string, title: string): boolean {
  const loc = locateTask(editor.getJSON(), heading, title);
  if (!loc) return false;
  const doc = editor.state.doc;
  const cursor = cursorPos(doc, loc);
  if (cursor < 0) return false;
  const chain = editor.chain();
  if (!typingElsewhere()) chain.focus();
  chain.setTextSelection(cursor).scrollIntoView().run();
  return true;
}
