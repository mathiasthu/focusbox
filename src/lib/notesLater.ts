// "A thought? Put it here and carry on": the words go under a small "Later" heading at the end of
// the notes. As plain lines, not bullets: bullets would count as today's own task list.
import { clearFocused } from "./focusedLine";
import { noteChecklistItems, setNoteItemDone } from "./mobileNotes";
import { norm, textOf } from "./notesThree";
import type { NotesDoc } from "./store";

type Node = { type?: string; content?: Node[]; [k: string]: unknown };

const HEADING = "Later";
const para = (text: string): Node => ({ type: "paragraph", content: [{ type: "text", text }] });
const blank = (n: Node | undefined) => !!n && n.type === "paragraph" && !textOf(n).trim();

export function addThought(doc: NotesDoc, value: string): NotesDoc {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return doc;
  const root = (doc && (doc as Node).type === "doc" ? doc : { type: "doc", content: [] }) as Node;
  const content = [...(root.content ?? [])];
  let at = -1;
  content.forEach((n, i) => {
    if (n.type === "heading" && norm(textOf(n)) === norm(HEADING)) at = i;
  });
  if (at < 0) {
    while (blank(content[content.length - 1])) content.pop();
    content.push({ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: HEADING }] }, para(text));
    return { ...root, content } as NotesDoc;
  }
  let end = at + 1;
  while (end < content.length && content[end].type !== "heading") end++;
  while (end > at + 1 && blank(content[end - 1])) end--;
  content.splice(end, 0, para(text));
  return { ...root, content } as NotesDoc;
}

export interface NoteLine {
  /** The line's own words, without the points under it. */
  text: string;
  key: string;
  done: boolean;
  path: number[];
}

const samePath = (a: number[], b: number[]) => a.length === b.length && a.every((n, i) => n === b[i]);

/** The line that carries the focus mark, or null. */
export function focusedLine(doc: NotesDoc): NoteLine | null {
  let path: number[] | null = null;
  const walk = (n: Node, at: number[]) => {
    if (path) return;
    if ((n.type === "listItem" || n.type === "taskItem") && (n.attrs as { focused?: unknown } | undefined)?.focused === true) path = at;
    n.content?.forEach((c, i) => walk(c, [...at, i]));
  };
  if (doc) walk(doc as Node, []);
  if (!path) return null;
  const item = noteChecklistItems(doc).find((i) => samePath(i.path, path!));
  return item ? { text: item.text, key: norm(item.text), done: item.done, path: item.path } : null;
}

/** Two lines can say the same ("Gym" in two lists), so a line is found by its place first, then by
 *  the focus mark, and only then by its words. */
function findLine(doc: NotesDoc, key: string, path: number[] | undefined, done: boolean): number[] | null {
  const hits = noteChecklistItems(doc).filter((i) => i.done === done && norm(i.text) === key);
  const focused = focusedLine(doc);
  const best =
    (path && hits.find((i) => samePath(i.path, path))) ?? (focused && hits.find((i) => samePath(i.path, focused.path))) ?? hits.find((i) => i.depth === 0) ?? hits[0];
  return best?.path ?? null;
}

/** Cross a line off, or bring it back. `key` is its text, normalised; `path` where it stood. */
export function setLineDone(doc: NotesDoc, key: string, done: boolean, path?: number[]): NotesDoc {
  const at = findLine(doc, key, path, !done);
  return at ? setNoteItemDone(doc, at, done) : doc;
}

/** Put the focus mark on one line and take it off every other. */
export function focusLine(doc: NotesDoc, key: string, path?: number[]): NotesDoc {
  const at = findLine(doc, key, path, false);
  if (!at || !doc) return doc;
  const set = (n: Node, level: number): Node =>
    level === at.length
      ? { ...n, attrs: { ...(n.attrs as object | undefined), focused: true } }
      : { ...n, content: n.content?.map((c, i) => (i === at[level] ? set(c, level + 1) : c)) };
  return set(clearFocused(doc) as Node, 0) as NotesDoc;
}
