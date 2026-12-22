import { useLayoutEffect, type RefObject } from "react";

/**
 * Keeps a tab row's marker (the line under a tab, or the pill behind it) on the active tab,
 * so the CSS can slide it there instead of having it jump.
 *
 * Sets on the row: `--marker-x` (px from the row's left padding edge), `--marker-w` (the
 * tab's width as a plain number, for scaleX) and `--marker-r` (px left over on the right).
 * `data-marker="ready"` is added one frame after the first placement: the CSS only
 * transitions once it is there, so the marker does not sweep in when the row first shows.
 * `deps` are whatever changes which tab is active or how wide the tabs are.
 */
export function useSlidingMarker(row: RefObject<HTMLElement | null>, activeSelector: string, deps: readonly unknown[]) {
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    let frame = 0;
    const place = () => {
      // Not on screen (the left column is a closed drawer in a narrow window): nothing can be
      // measured, and a marker "placed" at zero would sweep across when the drawer opens.
      // Start over, so the first real placement is again made without a transition.
      if (el.clientWidth === 0) {
        cancelAnimationFrame(frame);
        delete el.dataset.marker;
        return;
      }
      const tab = el.querySelector<HTMLElement>(activeSelector);
      if (!tab) {
        el.style.setProperty("--marker-w", "0");
        return;
      }
      el.style.setProperty("--marker-x", tab.offsetLeft + "px");
      el.style.setProperty("--marker-w", String(tab.offsetWidth));
      el.style.setProperty("--marker-r", Math.max(0, el.clientWidth - tab.offsetLeft - tab.offsetWidth) + "px");
      if (!el.dataset.marker) {
        el.dataset.marker = "placed";
        frame = requestAnimationFrame(() => { el.dataset.marker = "ready"; });
      }
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(el);
    for (const child of el.children) watch.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, activeSelector, ...deps]);
}
