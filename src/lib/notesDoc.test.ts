import { describe, expect, it } from "vitest";
import { isNotesDoc } from "./notesDoc";

const p = (...content: unknown[]) => ({ type: "doc", content: [{ type: "paragraph", content }] });

describe("isNotesDoc", () => {
  it("takes real notes, an empty one and one from a newer version", () => {
    expect(isNotesDoc({ type: "doc" })).toBe(true);
    expect(isNotesDoc(p({ type: "text", text: "a", marks: [{ type: "link", attrs: { href: "https://x.y" } }] }))).toBe(true);
    expect(isNotesDoc(p({ type: "somethingNew", attrs: { a: 1 }, content: [] }))).toBe(true);
  });
  it("refuses shapes that would break the app", () => {
    for (const bad of [null, undefined, "x", [], {}, { type: "doc", content: [null] }, { type: "doc", content: {} },
      p({ type: "text", text: 5 }), p({ type: "text" }), p({ type: "text", text: "a", marks: [null] }),
      p({ type: "text", text: "a", marks: [{ type: "link", attrs: { href: ["x"] } }] }), { type: "paragraph" }]) {
      expect(isNotesDoc(bad)).toBe(false);
    }
  });
  it("refuses endless nesting instead of overflowing the stack", () => {
    let n: unknown = { type: "text", text: "a" };
    for (let i = 0; i < 5000; i++) n = { type: "listItem", content: [n] };
    expect(isNotesDoc({ type: "doc", content: [n] })).toBe(false);
  });
});
