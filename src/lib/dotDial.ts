// The shape of the big round button. It lives in a 200 by 200 box; radius 100 is its edge.

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * The part of the disc that is used up, clockwise from the top. `gone` runs from 0 to 1, `r` is how
 * far the shape reaches (a touch over 100, so no thin line of the full colour shows). While the
 * slice is thin it stays near the rim, clear of the number in the middle.
 */
export function slicePath(gone: number, r = 100.4): string {
  if (gone <= 0.0005) return "";
  if (gone >= 0.9995) return `M100 ${100 - r}A${r} ${r} 0 1 1 99.9 ${100 - r}Z`;
  const a = gone * 2 * Math.PI;
  const hole = 62 * (1 - clamp((gone - 0.06) / 0.05, 0, 1));
  const big = gone > 0.5 ? 1 : 0;
  const at = (q: number) => `${round(100 + q * Math.sin(a))} ${round(100 - q * Math.cos(a))}`;
  return hole > 0.5
    ? `M100 ${round(100 - hole)}V${round(100 - r)}A${r} ${r} 0 ${big} 1 ${at(r)}L${at(hole)}A${round(hole)} ${round(hole)} 0 ${big} 0 100 ${round(100 - hole)}Z`
    : `M100 100V${round(100 - r)}A${r} ${r} 0 ${big} 1 ${at(r)}Z`;
}
const round = (n: number) => Math.round(n * 100) / 100;

/** The last sliver keeps clear of the number as well: radius of the empty middle. */
export function heartRadius(gone: number): number {
  return gone >= 0.9995 ? 0 : 62 * clamp((gone - 0.89) / 0.04, 0, 1);
}

/** Where the number changes colour, as a share of the turn. */
export function maskShare(gone: number): number {
  return gone < 0.11 ? 0 : gone > 0.91 ? 1 : gone;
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
