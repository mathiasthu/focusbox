// Only the notes and the fields you type in can be selected and copied; the rest of the app
// is buttons and labels. styles.css turns selection off visually (user-select). This stops
// Select All (Cmd/Ctrl+A or the Edit menu) from reaching for the whole page, notes included,
// when the cursor isn't in one of those places.

/** Where text can be selected. Keep in step with the user-select rule in styles.css. */
export const SELECTABLE = ".ProseMirror, input, textarea, .account__recovery";

/** True when a selection starting on this node should go ahead. */
export function canSelectFrom(target: EventTarget | null): boolean {
  const node = target as (Node & Partial<Element>) | null;
  // Selections often start on a text node, which has no closest() of its own.
  const el = node?.closest ? node : node?.parentElement;
  return !!el?.closest?.(SELECTABLE);
}

export function installTextSelection(): void {
  document.addEventListener("selectstart", (e) => {
    if (!canSelectFrom(e.target)) e.preventDefault();
  });
  // A click on unselectable ground no longer drops an existing highlight by itself, so text
  // marked in the notes would stay blue after clicking away. Checked after the click has
  // moved the focus: toolbar buttons keep the cursor in the notes, and their selection.
  document.addEventListener(
    "mousedown",
    (e) => {
      if (canSelectFrom(e.target)) return;
      setTimeout(() => {
        if (document.activeElement === document.body) window.getSelection()?.removeAllRanges();
      });
    },
    true,
  );
}
