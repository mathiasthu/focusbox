// Movement for the new look: measure, let React change the page, glide from the old place to the
// new one. Transform and opacity only, through the Web Animations API. Nothing in the app waits
// for any of this to finish: in a hidden window it simply doesn't play.

const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const DRAWER = "cubic-bezier(0.32, 0.72, 0, 1)";
const ID = "dot-glide";

export const calm = (): boolean =>
  typeof window === "undefined" || !window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Comes in from just below. */
export function rise(n: Element | null | undefined, delay = 60, y = 12): void {
  if (!n || typeof n.animate !== "function" || !n.getBoundingClientRect().width) return;
  if (calm()) {
    n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
    return;
  }
  n.animate([{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "none" }], {
    duration: 320,
    delay,
    easing: OUT,
    fill: "backwards",
  });
}

export interface Shot {
  rect: DOMRect;
  font: number;
  /** How wide the words are when they fit on one line, else 0. */
  words: number;
}

const fontOf = (n: Element) => parseFloat(getComputedStyle(n).fontSize) || 16;
function wordsOf(n: Element): number {
  const i = n.querySelector("i");
  if (!i) return 0;
  const r = i.getBoundingClientRect();
  return r.height < fontOf(n) * 1.7 ? r.width : 0;
}

/** Where everything marked data-g stands right now. */
export function shoot(root: Element | null): Map<string, Shot> {
  const out = new Map<string, Shot>();
  if (!root || calm()) return out;
  for (const n of root.querySelectorAll<HTMLElement>("[data-g]")) {
    const rect = n.getBoundingClientRect();
    if (rect.width) out.set(n.dataset.g!, { rect, font: fontOf(n), words: wordsOf(n) });
  }
  return out;
}

/** Glide from `before` to where things are now. */
export function glide(root: Element | null, before: Map<string, Shot>, skipDot = false): void {
  if (!root || !before.size || calm()) return;
  for (const n of root.querySelectorAll<HTMLElement>("[data-g]")) {
    const was = before.get(n.dataset.g!);
    const dot = n.dataset.g === "dot";
    if (!was || (dot && skipDot) || typeof n.animate !== "function") continue;
    for (const a of n.getAnimations()) if (a.id === ID) a.cancel();
    const b = n.getBoundingClientRect();
    if (!b.width) continue;
    const words = wordsOf(n);
    // Words on one line keep their width. Two lines becoming one may not run wider than they were.
    const k = dot
      ? was.rect.width / b.width
      : was.words && words
        ? was.words / words
        : words
          ? Math.min(was.font / fontOf(n), was.rect.width / words)
          : was.font / fontOf(n);
    const dx = dot ? was.rect.left + was.rect.width / 2 - b.left - b.width / 2 : was.rect.left - b.left;
    const dy = dot ? was.rect.top + was.rect.height / 2 - b.top - b.height / 2 : was.rect.top - b.top;
    if (Math.abs(dx) + Math.abs(dy) < 1 && Math.abs(k - 1) < 0.01) continue;
    n.style.transformOrigin = dot ? "50% 50%" : "0 0";
    n.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${k})` }, { transform: "none" }], {
      duration: 460,
      easing: DRAWER,
      id: ID,
    });
  }
}

/** Rows glide to their new place, new ones fade in. */
export function shuffle(list: Element | null, before: Map<string, number>): void {
  if (!list || calm()) return;
  for (const row of list.querySelectorAll<HTMLElement>("[data-row]")) {
    const y = before.get(row.dataset.row!);
    if (y === undefined) {
      rise(row, 90, 6);
      continue;
    }
    const dy = y - row.getBoundingClientRect().top;
    if (Math.abs(dy) > 1) row.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 320, easing: DRAWER });
  }
}
export function rowTops(list: Element | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of list?.querySelectorAll<HTMLElement>("[data-row]") ?? []) out.set(row.dataset.row!, row.getBoundingClientRect().top);
  return out;
}

/** A copy of what leaves fades out where it stood, so the new screen can take its place at once. */
export function fadeCopy(layer: HTMLElement | null, n: HTMLElement | null, root: Element | null): (() => void) | null {
  if (!layer || !n || !root || calm()) return null;
  const a = n.getBoundingClientRect();
  if (!a.width) return null;
  const r = root.getBoundingClientRect();
  const copy = n.cloneNode(true) as HTMLElement;
  copy.removeAttribute("id");
  for (const e of copy.querySelectorAll("[id]")) e.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  const css = getComputedStyle(n);
  // A copy starts at the top of its scrollers: put them where they were.
  const from = [n, ...n.querySelectorAll("*")];
  const to = [copy, ...copy.querySelectorAll("*")];
  const scrolled = from.flatMap((e, i) => (e.scrollTop ? [[to[i], e.scrollTop] as const] : []));
  copy.style.cssText += `;position:absolute;margin:0;left:${a.left - r.left}px;top:${a.top - r.top}px;width:${a.width}px;height:${a.height}px;--t:${css.getPropertyValue("--t")};--d:${css.getPropertyValue("--d")}`;
  return () => {
    layer.append(copy);
    for (const [e, top] of scrolled) e.scrollTop = top;
    const run = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 130, easing: "ease-out", fill: "forwards" });
    run.onfinish = () => copy.remove();
    window.setTimeout(() => copy.remove(), 600); // a hidden window never finishes it
  };
}

/** How long a page takes to go. */
export const SINK_MS = 240;
/** A whole page goes: it sinks a little and fades, and what lies behind it is there. */
export function sink(n: HTMLElement | null): Animation | null {
  if (!n || typeof n.animate !== "function") return null;
  const end = calm() ? { opacity: 0 } : { opacity: 0, transform: "translateY(14px)" };
  return n.animate([{ opacity: 1, ...(calm() ? {} : { transform: "none" }) }, end], { duration: calm() ? 150 : SINK_MS, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" });
}

/** One thing to follow with the eye: from where the task was finished to its place on the day. */
export function flyTo(layer: HTMLElement | null, from: DOMRect, target: Element | null, half: boolean, landed: () => void): void {
  const to = target?.getBoundingClientRect();
  if (!layer || !to?.width || !from.width || calm()) return landed();
  const f = document.createElement("div");
  f.className = `dt-fly${half ? " dt-fly--half" : ""}`;
  f.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
  if (!half) f.innerHTML = '<svg viewBox="0 0 200 200" aria-hidden="true"><path d="M63 103l26 26 49-55"/></svg>';
  layer.append(f);
  const dx = to.left + to.width / 2 - from.left - from.width / 2;
  const dy = to.top + to.height / 2 - from.top - from.height / 2;
  const end = { transform: `translate(${dx}px, ${dy}px) scale(${to.width / from.width})` };
  const ease = "cubic-bezier(0.5, 0, 0.2, 1)";
  const small = from.width < 60;
  const ms = small ? 460 : 720;
  f.animate(
    small
      ? [{ transform: "none", easing: ease }, end]
      : [{ transform: "none", easing: DRAWER }, { transform: "translate(0, -14px) scale(0.3)", offset: 0.34, easing: ease }, end],
    { duration: ms, fill: "forwards" },
  );
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    f.remove();
    landed();
  };
  window.setTimeout(finish, ms + 20);
}
