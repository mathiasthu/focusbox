import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markKeysInside } from "./keysInside";

const page = { name: "the editor" };
const other = { name: "a button elsewhere" };
let win: EventTarget;
let doc: { activeElement: unknown; hasFocus: () => boolean };
let front: boolean;
let marks: Set<string>;
let notes: HTMLElement;

beforeEach(() => {
  front = true;
  win = new EventTarget();
  heard.length = 0;
  const add = win.addEventListener.bind(win);
  win.addEventListener = (type: string, fn: EventListenerOrEventListenerObject | null, opt?: AddEventListenerOptions | boolean) => {
    heard.push([type, typeof opt === "object" ? opt.capture : opt]);
    add(type, fn, opt);
  };
  doc = { activeElement: other, hasFocus: () => front };
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  marks = new Set();
  notes = {
    contains: (n: unknown) => n === page,
    toggleAttribute: (name: string, on: boolean) => (on ? marks.add(name) : marks.delete(name), on),
    removeAttribute: (name: string) => void marks.delete(name),
  } as unknown as HTMLElement;
});
afterEach(() => vi.unstubAllGlobals());

const marked = () => marks.has("data-keys");
const focus = (el: unknown) => {
  win.dispatchEvent(new Event("blur"));
  doc.activeElement = el;
  win.dispatchEvent(new Event("focus"));
};
// Focus events of an element don't bubble: on the way to it they pass the window only for listeners
// that capture. The stand-in has no elements, so what the listeners ask for is checked here.
const heard: [string, unknown][] = [];
const windowFront = (on: boolean) => {
  front = on;
  win.dispatchEvent(new Event(on ? "focus" : "blur"));
};

describe("markKeysInside", () => {
  it("marks the notes while the keyboard is in them", () => {
    markKeysInside(notes);
    expect(marked()).toBe(false);
    focus(page);
    expect(marked()).toBe(true);
    focus(other);
    expect(marked()).toBe(false);
  });

  it("marks them again when the window comes back with the cursor still in them", () => {
    markKeysInside(notes);
    focus(page);
    windowFront(false);
    expect(marked()).toBe(false);
    windowFront(true);
    expect(marked()).toBe(true);
  });

  it("starts right when the cursor is already in them, and stops cleanly", () => {
    doc.activeElement = page;
    const stop = markKeysInside(notes);
    expect(marked()).toBe(true);
    stop();
    expect(marked()).toBe(false);
    focus(page);
    expect(marked()).toBe(false);
  });

  it("hears the focus events of what is inside, and the notes column uses it", () => {
    markKeysInside(notes);
    expect(heard).toEqual([["focus", true], ["blur", true]]);
    expect(readFileSync("src/components/dot/DotView.tsx", "utf8")).toContain("markKeysInside(notesCol.current)");
  });

  // WebKit leaves the style of a parent as it was when the window gets the keyboard back. A rule for
  // the toolbar with :focus-within then stays wrong, also while the pointer is over the notes.
  it("keeps :focus-within out of the rule that hides the toolbar", () => {
    const css = readFileSync("src/components/dot/dot.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = css.match(/[^{}]*\.toolbar[^{}]*\{[^}]*\}/g) ?? [];
    expect(rules.some((r) => r.includes("[data-keys]") && r.includes("opacity: 0"))).toBe(true);
    expect(rules.filter((r) => r.includes(":focus-within"))).toEqual([]);
  });
});
