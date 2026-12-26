import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { Circle } from "../../lib/design";
import { dotRadius, dotScale, minutesForScale, restMs, RING_PATH, RING_R, RING_WIDTH, ringDash, ringFade } from "../../lib/dotDial";
import { LONGEST, MOST, SHORTEST } from "../../lib/dotTasks";
import { calm } from "./motion";

/** What the button shows: a whole dot, a block running down, time over the block, or the half dot of
 *  a task that was stopped. */
export type Stage = "full" | "run" | "over" | "half";

interface Props {
  look: Circle;
  stage: Stage;
  /** The block and what is left of it, in milliseconds. Only read while it runs down. */
  total: number;
  left: number;
  /** The clock is running, not on hold. */
  going: boolean;
  tone: "clay" | "green";
  /** The finished tick is drawn over the disc. */
  ticked: boolean;
  /** Time over the block, as a share of a full turn around the edge; null = not over. */
  over: number | null;
  label: string;
  /** Nothing to press right now. Not `disabled`: that would throw the keyboard out of the window. */
  off: boolean;
  onPress: () => void;
  /** On the start screen the dot has the size of its block and can be pulled bigger or smaller. */
  minutes: number | null;
  onMinutes: (m: number) => void;
  /** Resting the pointer on it says what a press does. */
  hint?: string;
  children: ReactNode;
}

const RING = 2 * Math.PI * 108;
/** From an hour on the dot stays the same size. */
const sizeOf = (minutes: number) => dotScale(Math.min(LONGEST, minutes));

/** A jump (15 minutes more) glides there in this time. */
const GLIDE_MS = 420;

// The one round button: start button, clock and tick. What runs down is drawn straight into the SVG
// instead of through React: the clock renders once a second, and in between the edge moves on by
// itself in steps too small to see (restMs). Every render sets it right by the clock again.
export default function DotDial({ look, stage, total, left, going, tone, ticked, over, label, off, onPress, minutes, onMinutes, hint, children }: Props) {
  const btn = useRef<HTMLButtonElement>(null);
  const disc = useRef<SVGCircleElement>(null);
  const arc = useRef<SVGPathElement>(null);
  const size = useRef(320);
  /** The share that is used up, as it is drawn right now. */
  const shown = useRef(0);
  const slide = useRef<{ off: number; at: number } | null>(null);
  const was = useRef<{ look: Circle; stage: Stage } | null>(null);
  const [pull, setPull] = useState<number | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; r: number; unit: number; from: number; on: boolean } | null>(null);
  const dragged = useRef(false);
  const pressedAt = useRef(0);
  const home = minutes !== null;

  const paint = (g: number) => {
    shown.current = g;
    disc.current?.setAttribute("r", look === "ring" ? "100" : dotRadius(g, size.current).toFixed(3));
    const { dash, offset } = ringDash(g);
    arc.current?.setAttribute("stroke-dasharray", dash);
    arc.current?.setAttribute("stroke-dashoffset", offset);
    arc.current?.setAttribute("opacity", String(ringFade(g)));
  };
  const repaint = useRef(paint);
  repaint.current = paint;
  useLayoutEffect(() => {
    if (!btn.current || typeof ResizeObserver === "undefined") return;
    const o = new ResizeObserver(([e]) => {
      size.current = e.contentRect.width || size.current;
      btn.current?.toggleAttribute("data-small", size.current < 160); // no room for the third line
      repaint.current(shown.current);
    });
    o.observe(btn.current);
    return () => o.disconnect();
  }, []);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = { look, stage };
    // The ring is only there while a block runs. Outside it, it fades just as it stood.
    if (look === "ring" && stage !== "run" && before?.look === "ring") {
      slide.current = null;
      return;
    }
    const t0 = performance.now();
    const goal = stage === "run" && total > 0 ? 1 - left / total : stage === "over" ? 1 : 0;
    const moving = stage === "run" && going && !calm();
    const slid = (t: number) => (slide.current ? slide.current.off * (1 - Math.min(1, (t - slide.current.at) / GLIDE_MS)) ** 3 : 0);
    // A fresh ring starts where the clock is, and so does a dot that was out of sight.
    const fresh = !before || before.look !== look || before.stage === "over" || (look === "ring" && before.stage !== "run");
    if (fresh || calm()) slide.current = null;
    else if (Math.abs(shown.current - goal - slid(t0)) > 0.001) slide.current = { off: shown.current - goal, at: t0 };
    let frame = 0;
    let timer = 0;
    const step = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      const t = performance.now();
      if (slide.current && t - slide.current.at >= GLIDE_MS) slide.current = null;
      paint((moving ? Math.min(1, goal + (t - t0) / total) : goal) + slid(t));
      const rest = restMs(look, size.current, total);
      if (slide.current || (moving && rest < 20)) frame = requestAnimationFrame(step);
      // A hidden window gets no frames: be right when it comes back.
      if (slide.current) timer = window.setTimeout(step, GLIDE_MS + 60);
      else if (moving && rest >= 20) timer = window.setTimeout(step, rest);
    };
    step();
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [look, stage, total, left, going]);
  useEffect(() => {
    if (!home) setPull(null);
  }, [home]);

  const reach = (e: PointerEvent) => {
    const r = btn.current!.getBoundingClientRect();
    return Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) / (r.width / 2);
  };
  const down = (e: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    if (!home || drag.current || e.button !== 0 || reach(e) < 0.74) return;
    const r = btn.current!.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    drag.current = { id: e.pointerId, x, y, r: Math.hypot(e.clientX - x, e.clientY - y), unit: r.width / 2 / sizeOf(minutes), from: minutes, on: false };
    btn.current!.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) {
      btn.current!.toggleAttribute("data-rim", home && e.pointerType === "mouse" && reach(e) > 0.82);
      return;
    }
    if (e.pointerId !== d.id) return;
    const r = Math.hypot(e.clientX - d.x, e.clientY - d.y);
    if (!d.on && Math.abs(r - d.r) < 4) return;
    d.on = dragged.current = true;
    const raw = r / d.unit;
    const least = dotScale(SHORTEST);
    const most = dotScale(LONGEST);
    // Past the ends it gives a little, so the end is felt instead of hit.
    setPull(raw > most ? most + Math.min(0.05, (raw - most) * 0.15) : raw < least ? least - Math.min(0.04, (least - raw) * 0.15) : raw);
    // Pulling reaches an hour. A longer block keeps its length until the dot is made smaller.
    const pulled = minutesForScale(raw, SHORTEST, LONGEST);
    onMinutes(pulled === LONGEST ? Math.max(LONGEST, d.from) : pulled);
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setPull(null);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); // holding a key is one press
    const by = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5 }[e.key];
    if (!by || !home) return;
    e.preventDefault();
    onMinutes(Math.min(MOST, Math.max(SHORTEST, minutes + by)));
  };

  return (
    <button
      ref={btn}
      type="button"
      className={`dt-dot dt-dot--${look} dt-dot--${tone}${stage === "run" && !going ? " dt-dot--still" : ""}${ticked ? " dt-dot--ticked" : ""}${over !== null ? " dt-dot--over" : ""}${pull !== null ? " dt-dot--pulled" : ""}`}
      data-g="dot"
      data-stage={stage}
      style={home ? ({ "--k": pull ?? sizeOf(minutes) } as React.CSSProperties) : undefined}
      aria-label={label}
      title={hint}
      aria-disabled={off || undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={() => btn.current?.removeAttribute("data-rim")}
      onKeyDown={keys}
      onClick={() => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        // A double click is one press: otherwise it would start and pause at once.
        const now = performance.now();
        if (now - pressedAt.current < 500) return;
        pressedAt.current = now;
        onPress();
      }}
    >
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <circle className="dt-dot__bed" cx="100" cy="100" r="100" />
        {look === "ring" && (
          <g className="dt-dot__ring" fill="none" strokeWidth={RING_WIDTH}>
            <circle className="dt-dot__track" cx="100" cy="100" r={RING_R} strokeWidth={RING_WIDTH - 0.8} />
            <g className="dt-dot__left">
              <path ref={arc} d={RING_PATH} strokeLinecap="round" />
            </g>
          </g>
        )}
        <circle className="dt-dot__full" ref={disc} cx="100" cy="100" />
        <path className="dt-dot__half" d="M100 -.4A100.4 100.4 0 0 1 100 200.4Z" />
        <circle className="dt-dot__edge" cx="100" cy="100" r="99" />
        <circle
          className="dt-dot__over"
          cx="100"
          cy="100"
          r="108"
          style={{ strokeDasharray: RING, strokeDashoffset: RING * (1 - Math.min(1, over ?? 0)), opacity: over !== null ? 1 : 0 }}
        />
        <path className="dt-dot__tick" d="M63 103l26 26 49-55" />
      </svg>
      <span className="dt-dot__text">{children}</span>
    </button>
  );
}
