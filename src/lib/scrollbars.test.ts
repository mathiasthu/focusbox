import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCROLL_SHOW_MS, installScrollbarFade } from "./scrollbars";

// A minimal document: just enough for a capture-phase scroll listener and classList.
function fakeEl() {
  const classes = new Set<string>();
  return { classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c) } };
}
function fakeDoc() {
  let handler: ((e: Event) => void) | null = null;
  return {
    scrollingElement: fakeEl(),
    addEventListener: (_: string, h: (e: Event) => void) => (handler = h),
    removeEventListener: () => (handler = null),
    scroll: (target: unknown) => handler?.({ target } as unknown as Event),
  };
}

describe("scrollbars show only while scrolling", () => {
  let doc: ReturnType<typeof fakeDoc>;
  let uninstall: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    doc = fakeDoc();
    uninstall = installScrollbarFade(doc as unknown as Document);
  });
  afterEach(() => {
    uninstall();
    vi.useRealTimers();
  });

  it("marks the scroller while it scrolls and clears it shortly after", () => {
    const box = fakeEl();
    doc.scroll(box);
    expect(box.classList.contains("is-scrolling")).toBe(true);
    vi.advanceTimersByTime(SCROLL_SHOW_MS - 100);
    doc.scroll(box); // still scrolling: stays shown
    vi.advanceTimersByTime(SCROLL_SHOW_MS - 100);
    expect(box.classList.contains("is-scrolling")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(box.classList.contains("is-scrolling")).toBe(false);
  });

  it("only the element that scrolls shows its scrollbar; the page itself counts too", () => {
    const a = fakeEl();
    const b = fakeEl();
    doc.scroll(a);
    expect(a.classList.contains("is-scrolling")).toBe(true);
    expect(b.classList.contains("is-scrolling")).toBe(false);
    doc.scroll(doc); // a scroll of the document itself
    expect(doc.scrollingElement.classList.contains("is-scrolling")).toBe(true);
  });
});
