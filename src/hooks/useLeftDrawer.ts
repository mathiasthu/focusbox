import { useCallback, useEffect, useState } from "react";

/** Same breakpoint as the left column (@media rule next to .app in styles.css). */
const WIDE = "(min-width: 1100px)";

/**
 * In a narrow window the left column (Today, Tasks, Habits) has no room beside the timer, so
 * a "Today" pill slides it in over the timer instead. A click elsewhere, Escape or widening
 * the window closes it. The event card and the undo toast belong to the column but sit
 * outside it, so clicks on them keep it open.
 */
export function useLeftDrawer(enabled: boolean): { open: boolean; toggle: () => void; close: () => void } {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!enabled) setOpen(false);
  }, [enabled]);

  useEffect(() => {
    if (!open) return;
    // The calendar was hidden until now, so its own "scroll to now" had nothing to scroll.
    document.querySelector(".today-cal__now")?.scrollIntoView({ block: "center" });
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest?.(".app__today, .today-pill, .cal-card, .undo-toast, .google-dialog")) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setOpen(false);
    };
    const media = window.matchMedia(WIDE);
    const onMedia = () => media.matches && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    // On window, after the calendar's and the Ask panel's own Escape.
    window.addEventListener("keydown", onKey);
    media.addEventListener("change", onMedia);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
      media.removeEventListener("change", onMedia);
    };
  }, [open]);

  return { open, toggle: () => setOpen((o) => !o), close };
}
