/**
 * Does this value have the shape of a notes document?
 *
 * Structure only: objects where nodes belong, lists where lists belong, strings where text
 * and links belong, and a depth limit. A node type this version doesn't know is fine: it
 * comes from a newer app, and refusing it would throw that note away. Everything that reads
 * the stored note (the focus line, the merge, the editor) assumes at least this much, and one
 * wrong shape used to blank the whole window at every start.
 */
const MAX_DEPTH = 200;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function okMark(m: unknown): boolean {
  if (!isObj(m) || typeof m.type !== "string") return false;
  if (m.attrs == null) return true;
  if (!isObj(m.attrs)) return false;
  const href = m.attrs.href;
  return href == null || typeof href === "string";
}

function okNode(n: unknown, depth: number): boolean {
  if (depth > MAX_DEPTH || !isObj(n) || typeof n.type !== "string") return false;
  if (n.type === "text" && typeof n.text !== "string") return false;
  if (n.text !== undefined && typeof n.text !== "string") return false;
  if (n.attrs != null && !isObj(n.attrs)) return false;
  if (n.marks != null && !(Array.isArray(n.marks) && n.marks.every(okMark))) return false;
  if (n.content == null) return true;
  return Array.isArray(n.content) && n.content.every((c) => okNode(c, depth + 1));
}

export function isNotesDoc(v: unknown): v is Obj {
  return isObj(v) && v.type === "doc" && okNode(v, 0);
}
