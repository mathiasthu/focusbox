import type { NotesDoc } from "./store";

type NoteNode = {
  type: string;
  content?: NoteNode[];
  attrs?: Record<string, unknown>;
  marks?: { type: string; [key: string]: unknown }[];
  text?: string;
  [key: string]: unknown;
};

export interface NoteChecklistItem {
  path: number[];
  text: string;
  done: boolean;
  depth: number;
}

function ownTextNodes(item: NoteNode): NoteNode[] {
  const visit = (node: NoteNode): NoteNode[] =>
    node.type === "text" ? [node] : (node.content ?? []).flatMap(visit);
  return (item.content ?? [])
    .filter((node) => node.type !== "bulletList" && node.type !== "orderedList" && node.type !== "taskList")
    .flatMap(visit);
}

function isList(type: string): boolean {
  return type === "bulletList" || type === "orderedList" || type === "taskList";
}

/** Only actual Notes list items appear on the phone; headings and prose stay untouched. */
export function noteChecklistItems(doc: NotesDoc): NoteChecklistItem[] {
  const items: NoteChecklistItem[] = [];
  const walk = (node: NoteNode, path: number[], depth: number) => {
    if (node.type === "listItem" || node.type === "taskItem") {
      const texts = ownTextNodes(node);
      const text = texts.map((part) => part.text ?? "").join("").trim();
      if (text) {
        items.push({
          path,
          text,
          done: node.type === "taskItem"
            ? node.attrs?.checked === true
            : texts.length > 0 && texts.every((part) => part.marks?.some((mark) => mark.type === "strike")),
          depth,
        });
      }
    }
    node.content?.forEach((child, index) => {
      if (isList(node.type) || isList(child.type)) {
        walk(child, [...path, index], isList(child.type) && path.length > 0 ? depth + 1 : depth);
      }
    });
  };
  if (doc && doc.type === "doc") walk(doc as NoteNode, [], 0);
  return items;
}

function changeOwnText(node: NoteNode, done: boolean): NoteNode {
  if (node.type === "text") {
    const marks = (node.marks ?? []).filter((mark) => mark.type !== "strike");
    if (done) marks.push({ type: "strike" });
    const next = { ...node };
    if (marks.length) next.marks = marks;
    else delete next.marks;
    return next;
  }
  return node.content ? { ...node, content: node.content.map((child) => changeOwnText(child, done)) } : node;
}

/** Toggle a single list item in the existing TipTap JSON without altering neighboring content. */
export function setNoteItemDone(doc: NotesDoc, path: number[], done: boolean): NotesDoc {
  if (!doc || doc.type !== "doc" || path.length < 2) return doc;
  const root = doc as NoteNode;
  let node = root;
  for (const index of path) {
    if (!Number.isInteger(index) || index < 0 || !node.content?.[index]) return doc;
    node = node.content[index];
  }
  if (node.type !== "listItem" && node.type !== "taskItem") return doc;
  if (!ownTextNodes(node).length) return doc;

  let changed: NoteNode;
  if (node.type === "taskItem") {
    changed = { ...node, attrs: { ...node.attrs, checked: done } };
  } else {
    changed = {
      ...node,
      content: node.content?.map((child) => isList(child.type) ? child : changeOwnText(child, done)),
    };
  }
  const replace = (parent: NoteNode, level: number): NoteNode => ({
    ...parent,
    content: parent.content?.map((child, index) =>
      index === path[level] ? (level === path.length - 1 ? changed : replace(child, level + 1)) : child,
    ),
  });
  return replace(root, 0) as NotesDoc;
}

/** An external edit or account change invalidates the one-step undo. */
export function noteForUndo(
  current: NotesDoc,
  edit: { before: NotesDoc; after: NotesDoc } | null,
): NonNullable<NotesDoc> | undefined {
  if (!edit || edit.after !== current) return undefined;
  // null means this device has never seen a note. Sync would restore the first
  // item from the server, so represent its removal as an explicit empty note.
  return edit.before ?? { type: "doc", content: [{ type: "paragraph" }] };
}

/** One bullet per non-blank line, in a single edit even for a long paste. */
export function appendNoteItem(doc: NotesDoc, value: string): NotesDoc {
  const additions: NoteNode[] = [];
  for (const line of value.split(/\r\n?|\n/)) {
    const text = line.trim();
    if (!text) continue;
    additions.push({
      type: "listItem",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
  }
  if (!additions.length) return doc;
  const root = doc?.type === "doc" && Array.isArray(doc.content)
    ? doc as NoteNode
    : { type: "doc", content: [] as NoteNode[] };
  const content = [...(root.content ?? [])];
  while (content.length && content[content.length - 1].type === "paragraph"
    && !content[content.length - 1].content?.length) content.pop();
  const last = content[content.length - 1];
  if (last?.type === "bulletList") {
    content[content.length - 1] = { ...last, content: [...(last.content ?? []), ...additions] };
  } else {
    content.push({ type: "bulletList", content: additions });
  }
  return { ...root, content } as NotesDoc;
}
