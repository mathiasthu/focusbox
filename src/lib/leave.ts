// A row leaving a list: it folds up and fades, so the rows below slide into place instead of
// jumping. One short run through the Web Animations API; nothing keeps repainting after it.

/** How long a fresh tick stays in view before its row goes. */
export const TICK_HOLD_MS = 180;
const LEAVE_MS = 200;
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)"; // --ease-out in styles.css

function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/** Resolves when the row is folded, or at once when there is nothing to see. Never rejects. */
export async function playLeave(row: HTMLElement | null | undefined): Promise<void> {
  if (!row?.isConnected || typeof row.animate !== "function") return;
  const fade = reducedMotion();
  const { paddingTop, paddingBottom } = getComputedStyle(row);
  const from = { opacity: 1, height: `${row.offsetHeight}px`, paddingTop, paddingBottom };
  const to = { opacity: 0, height: "0px", paddingTop: "0px", paddingBottom: "0px" };
  row.style.overflow = "hidden";
  const run = row.animate(fade ? [{ opacity: 1 }, { opacity: 0 }] : [from, to], { duration: LEAVE_MS, easing: EASE_OUT, fill: "forwards" });
  // `finished` can wait forever in a hidden window, and a ticked task must never wait on that.
  await Promise.race([run.finished.catch(() => {}), new Promise((r) => setTimeout(r, LEAVE_MS + 80))]);
  // Normally the row is gone by now. If it stays after all (an error), show it again.
  setTimeout(() => {
    run.cancel();
    row.style.overflow = "";
  }, 60);
}
