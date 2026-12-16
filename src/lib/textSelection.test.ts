import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canSelectFrom, SELECTABLE } from "./textSelection";

const element = (inside: boolean) => ({ closest: (s: string) => (inside && s === SELECTABLE ? {} : null) });
const textIn = (parent: object | null) => ({ parentElement: parent });
const from = (node: unknown) => canSelectFrom(node as EventTarget | null);

describe("canSelectFrom", () => {
  it("allows the notes and typing fields, from the element or its text", () => {
    expect(from(element(true))).toBe(true);
    expect(from(textIn(element(true)))).toBe(true);
  });

  it("refuses everything else", () => {
    expect(from(element(false))).toBe(false);
    expect(from(textIn(element(false)))).toBe(false);
    expect(from(textIn(null))).toBe(false); // document
    expect(from(null)).toBe(false);
  });

  it("names the same places as the stylesheet", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const rule = css.match(/([^{}]+)\{\s*-webkit-user-select: text;\s*user-select: text;\s*\}/);
    expect(rule?.[1].replace(/\/\*[\s\S]*?\*\//g, "").trim().split(/,\s*/)).toEqual(SELECTABLE.split(", "));
  });
});
