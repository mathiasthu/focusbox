// Scrollbars that show only while something scrolls (and when the pointer is on them), like
// macOS's own. The app styles its scrollbars (styles.css, "Scrollbars"), and a styled scrollbar
// in WebKit never hides by itself, so: the thumb is transparent unless its scroller has the
// `is-scrolling` class, which a scroll adds and takes away again shortly after it stops.

export const SCROLL_SHOW_MS = 900;

/** Install once per window. Returns the uninstall function (tests, hot reload). */
export function installScrollbarFade(doc: Document = document): () => void {
  const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
  const onScroll = (e: Event) => {
    const t = e.target as Element | Document | null;
    const el = t && "classList" in t ? t : doc.scrollingElement;
    if (!el) return;
    el.classList.add("is-scrolling");
    const prev = timers.get(el);
    if (prev) clearTimeout(prev);
    timers.set(
      el,
      setTimeout(() => {
        timers.delete(el);
        el.classList.remove("is-scrolling");
        repaintScrollbar(el);
      }, SCROLL_SHOW_MS),
    );
  };
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => doc.removeEventListener("scroll", onScroll, { capture: true });
}

/** WebKit doesn't always repaint a styled scrollbar when only its class changed and nothing
 *  scrolls; re-creating it within the same frame (no visible flicker) makes it pick up the
 *  hidden thumb. The scroll position is kept. */
function repaintScrollbar(el: Element): void {
  if (typeof HTMLElement === "undefined" || !(el instanceof HTMLElement)) return;
  const top = el.scrollTop;
  const prev = el.style.overflowY;
  el.style.overflowY = "hidden";
  void el.offsetHeight;
  el.style.overflowY = prev;
  el.scrollTop = top;
}
