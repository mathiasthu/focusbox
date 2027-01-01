// The second half of a double click, or of Enter pressed twice, lands on whatever has just appeared
// under the pointer or taken the keyboard. It isn't an answer to that.
export const DOUBLE_MS = 400;

/** Whether a press now belongs to the one that made this appear at `since` (performance.now()). */
export const isSecondHalf = (since: number): boolean => performance.now() - since < DOUBLE_MS;
