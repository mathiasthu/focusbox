/**
 * Cut a text to at most `max` UTF-16 units without leaving half a character behind.
 *
 * An emoji is two units. `slice` can stop between them, and a lone half makes the desktop
 * bridge refuse the whole message it travels in: saving the notes, or a question to Claude.
 */
export function cutText(s: string, max: number): string {
  if (s.length <= max) return s;
  const end = max > 0 && isHigh(s.charCodeAt(max - 1)) && isLow(s.charCodeAt(max)) ? max - 1 : max;
  return s.slice(0, Math.max(0, end));
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Replace halves that are already in a text (stored by an older version) with U+FFFD.
 * Written as a loop: older macOS WebKit can't even parse a look-behind pattern. */
export function mendText(s: string): string {
  let out = "";
  for (const ch of s) out += ch.length === 1 && (isHigh(ch.charCodeAt(0)) || isLow(ch.charCodeAt(0))) ? "\uFFFD" : ch;
  return out;
}
