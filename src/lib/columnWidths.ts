// Draggable column widths (desktop layout, 14 Dec 2026).
//
// Pure maths plus a small localStorage record. The widths are per device and never
// synced: the sync server only accepts its fixed blob keys (see CLAUDE.md), and a window
// width on one machine means nothing on another.
//
// null means "never dragged": the left column keeps its 280px and the timer column
// shares the rest equally with the notes, exactly the old 280px / 1fr / 1fr layout.

export const LEFT_DEFAULT = 280;
export const LEFT_MIN = 220;
export const LEFT_MAX = 440;
/** The timer column needs this much for its dial and preset chips. */
export const FOCUS_MIN = 410;
export const NOTES_MIN = 320;
/** Same breakpoint as `.app--habits` in styles.css: below it the left column is hidden. */
export const LEFT_BREAKPOINT = 1100;
/** Arrow keys move a divider by this much (Shift: four times as far). */
export const KEY_STEP = 16;

const KEY = "focusbox-column-widths";

export interface Stored {
  left: number | null;
  focus: number | null;
}

export interface Widths {
  /** 0 when the left column isn't shown. */
  left: number;
  focus: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null;
}

/** The widths to draw for a window `total` px wide. Never leaves a column below its minimum
 *  when there is room for all minimums; on a window too small for that, falls back to the
 *  default split. */
export function resolve(stored: Stored, total: number, leftShown: boolean): Widths {
  let left = 0;
  if (leftShown) {
    const hi = Math.min(LEFT_MAX, total - FOCUS_MIN - NOTES_MIN);
    left = hi >= LEFT_MIN ? clamp(stored.left ?? LEFT_DEFAULT, LEFT_MIN, hi) : LEFT_DEFAULT;
  }
  const rest = total - left;
  const even = Math.round(rest / 2);
  const hi = rest - NOTES_MIN;
  const focus = hi >= FOCUS_MIN ? clamp(stored.focus ?? even, FOCUS_MIN, hi) : even;
  return { left, focus };
}

export function load(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    return { left: num(v?.left), focus: num(v?.focus) };
  } catch {
    return { left: null, focus: null };
  }
}

export function save(s: Stored): void {
  try {
    if (s.left === null && s.focus === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode or full: the widths just won't be remembered */
  }
}
