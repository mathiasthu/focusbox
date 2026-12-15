// When the running timer next needs to redraw. The readout shows whole seconds (rounded
// up), so it only changes when the remaining time crosses a whole second. Waking exactly
// then, instead of on every screen refresh (60 to 120 times a second), keeps the app
// almost idle while a focus session runs. The ring moves once a second too: at most a
// couple of pixels per step, even on a short timer.

/** A few ms past the boundary, so the readout has really changed when the tick lands. */
export const TICK_SLACK_MS = 5;

/** Milliseconds until the readout (Math.ceil(remaining / 1000)) next changes. */
export function nextTickDelay(remainingMs: number): number {
  if (remainingMs <= 0) return 0;
  const intoSecond = remainingMs % 1000;
  return (intoSecond === 0 ? 1000 : intoSecond) + TICK_SLACK_MS;
}
