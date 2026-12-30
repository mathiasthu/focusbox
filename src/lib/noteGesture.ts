/** Once a gesture picks an axis, a diagonal scroll cannot turn into a checkoff. */
export type NoteGesture = "tap" | "scroll" | "swipe";

export function noteGesture(current: NoteGesture, dx: number, dy: number, threshold = 9): NoteGesture {
  if (current !== "tap" || Math.max(Math.abs(dx), Math.abs(dy)) < threshold) return current;
  return Math.abs(dy) > Math.abs(dx) * 0.8 ? "scroll" : "swipe";
}

/** The row can be crossed out in either direction. Reversing before release cancels it. */
export function crossesNote(dx: number, width: number): boolean {
  return Math.abs(dx) > Math.min(78, width * 0.26);
}
