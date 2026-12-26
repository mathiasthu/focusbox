// The shape of the big round button. It lives in a 200 by 200 box; radius 100 is its edge.

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Shrinking dot: how small it gets, as a share of its full width. The words in the middle don't
 *  shrink along, and they need more of a small button than of a big one. `size` is its width in px. */
export function smallestDot(size: number): number {
  return clamp(0.62 + (400 - size) * 0.0008, 0.62, 0.86);
}

/** Shrinking dot: its radius when this share of the block is used up. Even in area, not in width, so
 *  what is left of the colour is what is left of the time. */
export function dotRadius(gone: number, size: number): number {
  return 100 * Math.sqrt(1 - clamp(gone, 0, 1) * (1 - smallestDot(size) ** 2));
}

/** Open ring: the middle of the band, and how wide the band is. */
export const RING_R = 91.5;
export const RING_WIDTH = 17;
const RING_LENGTH = 2 * Math.PI * RING_R;
/** The whole ring, drawn backwards from the top: what is left always ends at the top. */
export const RING_PATH = `M100 ${100 - RING_R}A${RING_R} ${RING_R} 0 0 0 100 ${100 + RING_R}A${RING_R} ${RING_R} 0 0 0 100 ${100 - RING_R}`;

/** Open ring: what is left, as a dash and where it begins. The round ends stick out by half the band's
 *  width, so the line stops short of the top and of the clock by that much; at the very start the
 *  ring is closed. The gap is longer than the ring, so the dash never repeats. */
export function ringDash(gone: number): { dash: string; offset: string } {
  const g = clamp(gone, 0, 1);
  const ends = RING_WIDTH * clamp(g / 0.01, 0, 1);
  const line = Math.max(0.01, (1 - g) * RING_LENGTH - ends);
  return { dash: `${line.toFixed(3)} ${Math.ceil(RING_LENGTH) + 40}`, offset: (-ends / 2).toFixed(3) };
}
/** Two round ends are a dot, and it can't get any shorter: the last bit of the time fades instead. */
export function ringFade(gone: number): number {
  return clamp(((1 - gone) * RING_LENGTH) / RING_WIDTH, 0, 1);
}

/** How long the edge can stand still before anyone could see it: it moves on after a fourteenth of a
 *  pixel. Hours on the clock then cost a few small redraws a second instead of sixty. */
export function restMs(circle: "shrink" | "ring", size: number, totalMs: number): number {
  const least = smallestDot(size);
  const px = circle === "ring" ? 2 * Math.PI * (RING_R / 100) * (size / 2) : ((1 - least ** 2) / (2 * least)) * (size / 2);
  return clamp((0.07 * totalMs) / Math.max(1, px), 0, 1000);
}

/** A longer block is a bigger dot. */
export function dotScale(minutes: number): number {
  return 0.72 + 0.0826 * Math.sqrt(minutes);
}

/** The block length for a dot pulled to this scale, in steps of five. */
export function minutesForScale(scale: number, min: number, max: number): number {
  const s = clamp(scale, dotScale(min), dotScale(max));
  return clamp(Math.round(((s - 0.72) / 0.0826) ** 2 / 5) * 5, min, max);
}

/** What fits on a button: "45", "1 h", "1.5 h", "1 h 40". */
export function lengthWord(m: number): string {
  if (m < 60) return String(m);
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : m % 60 === 30 ? `${h}.5 h` : `${h} h ${m % 60}`;
}

/** In a sentence: "45 minutes", "1 hour", "2 h 15". */
export function timeWord(m: number): string {
  if (m < 60) return minuteWord(m);
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60}` : `${h} hour${h === 1 ? "" : "s"}`;
}

/** A length typed by hand, in minutes: "90", "90 min", "1.5", "2h", "1h30", "1:30". 0 = not a length. */
export function readMinutes(raw: string): number {
  const s = raw.toLowerCase().replace(",", ".").replace(/\s+/g, "");
  const hours = /^(\d+(?:\.\d+)?)(?:h|hr|hrs|hour|hours|u|uur)(\d{1,2})?(?:m|min)?$/.exec(s);
  if (hours) return Math.round(Number(hours[1]) * 60 + Number(hours[2] ?? 0));
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(s);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const plain = /^(\d+)(\.\d+)?(m|min|mins|minutes)?$/.exec(s);
  if (!plain) return 0;
  // "1.5" next to buttons that say 1.5 h means hours.
  return plain[2] && !plain[3] ? Math.round(Number(plain[1] + plain[2]) * 60) : Math.round(Number(plain[1] + (plain[2] ?? "")));
}

export function minuteWord(n: number): string {
  return `${n} minute${n === 1 ? "" : "s"}`;
}

/** "Then write two lines back": the first letter goes small, unless it is a name or a short form. */
export function lowerFirst(s: string): string {
  return /^(I\b|I'|[A-Z][A-Z0-9])/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
}
