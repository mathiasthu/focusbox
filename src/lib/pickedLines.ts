// "Do this" on a line of the notes (the new look). The pick is an id on the line itself, so it stays
// with the line when its words change, when another line says the same, and after a restart. Nothing
// else in the notes is ever a task. Pure JSON transforms; they never change their input.
import { clearFocused } from "./focusedLine";
import { noteChecklistItems, setNoteItemDone, type NoteChecklistItem } from "./mobileNotes";
import { norm } from "./notesThree";
import type { NotesDoc } from "./store";

type Node = { type?: string; attrs?: Record<string, unknown>; content?: Node[]; [k: string]: unknown };

export interface PickedLine {
  id: string;
  /** The line's own words, without the points under it. */
  text: string;
  done: boolean;
  /** It carries the focus mark: its clock runs, or ran when the app closed. */
  focused: boolean;
}

function nodeAt(doc: NotesDoc, path: number[]): Node | null {
  let n: Node | undefined = doc as Node;
  for (const i of path) n = n?.content?.[i];
  return n ?? null;
}

function change(n: Node, path: number[], fn: (n: Node) => Node): Node {
  if (!path.length) return fn(n);
  const [i, ...rest] = path;
  return { ...n, content: n.content?.map((c, k) => (k === i ? change(c, rest, fn) : c)) };
}
const setAttrs = (doc: NotesDoc, path: number[], attrs: Record<string, unknown>) =>
  change(doc as Node, path, (n) => ({ ...n, attrs: { ...n.attrs, ...attrs } })) as NotesDoc;

/** Whole lines only: the points under a line belong to it. */
const lines = (doc: NotesDoc): NoteChecklistItem[] => (doc ? noteChecklistItems(doc).filter((i) => i.depth === 0) : []);
const idOf = (doc: NotesDoc, path: number[]): string | null => {
  const id = nodeAt(doc, path)?.attrs?.picked;
  return typeof id === "string" && id ? id : null;
};
const holds = (path: number[], inner: number[]) => path.every((n, i) => inner[i] === n);

function focusPath(doc: NotesDoc): number[] | null {
  let hit: number[] | null = null;
  const walk = (n: Node, at: number[]) => {
    if (hit) return;
    if ((n.type === "listItem" || n.type === "taskItem") && n.attrs?.focused === true) hit = at;
    n.content?.forEach((c, i) => walk(c, [...at, i]));
  };
  if (doc) walk(doc as Node, []);
  return hit;
}

/** The picked lines, in the order of the notes. A line that was copied counts once. */
export function pickedLines(doc: NotesDoc): PickedLine[] {
  const mark = focusPath(doc);
  const out: PickedLine[] = [];
  for (const l of lines(doc)) {
    const id = idOf(doc, l.path);
    if (!id || out.some((x) => x.id === id)) continue;
    out.push({ id, text: l.text, done: l.done, focused: !!mark && holds(l.path, mark) });
  }
  return out;
}

const pathOf = (doc: NotesDoc, id: string) => lines(doc).find((l) => idOf(doc, l.path) === id) ?? null;

/** Cross the picked line off, or bring it back. Gone or already so: nothing changes, no other line is touched. */
export function setPickedDone(doc: NotesDoc, id: string, done: boolean): NotesDoc {
  const l = pathOf(doc, id);
  return !l || l.done === done ? doc : setNoteItemDone(doc, l.path, done);
}

/** Put the focus mark on the picked line and take it off every other. */
export function focusPicked(doc: NotesDoc, id: string): NotesDoc {
  const l = pathOf(doc, id);
  return !l || l.done ? doc : setAttrs(clearFocused(doc), l.path, { focused: true });
}

/** Not a task after all: the line is only a note again. */
export function unpick(doc: NotesDoc, id: string): NotesDoc {
  let next = doc;
  for (const l of lines(doc)) if (idOf(doc, l.path) === id) next = setAttrs(next, l.path, { picked: null });
  return next;
}

/** At the start of the app and of a day: a finished line is a plain note again, so writing it down
 *  anew, or taking the line through it away tomorrow, doesn't make it a task by itself. */
export function tidyPicks(doc: NotesDoc): NotesDoc {
  let next = doc;
  const seen = new Set<string>();
  for (const l of lines(doc)) {
    const id = idOf(doc, l.path);
    if (!id) continue;
    if (l.done || seen.has(id)) next = setAttrs(next, l.path, { picked: null });
    else seen.add(id);
  }
  return next;
}

/**
 * Lines that were tasks before picks lived on the line: the one with the focus mark, and those whose
 * words are in `keys` (worked on already). Gives the new ids by the old words.
 */
export function adoptLines(doc: NotesDoc, keys: string[], newId: () => string): { doc: NotesDoc; ids: Record<string, string> } {
  let next = doc;
  const ids: Record<string, string> = {};
  const mark = focusPath(doc);
  for (const l of lines(doc)) {
    const key = norm(l.text);
    if (l.done || key in ids) continue;
    if (!keys.includes(key) && !(mark && holds(l.path, mark))) continue;
    const had = idOf(doc, l.path);
    ids[key] = had ?? newId();
    if (!had) next = setAttrs(next, l.path, { picked: ids[key] });
  }
  return { doc: next, ids };
}
