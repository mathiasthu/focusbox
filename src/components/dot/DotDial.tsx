import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { dotScale, heartRadius, maskShare, minutesForScale, slicePath } from "../../lib/dotDial";
import { LONGEST, MOST, SHORTEST } from "../../lib/dotTasks";
import { calm } from "./motion";

interface Props {
  /** Share of the block that is used up, 0 to 1. */
  gone: number;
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

// The one round button: start button, clock and tick. The used part is drawn straight into the
// SVG instead of through React, so a jump (15 minutes more) can glide while the clock ticks.
export default function DotDial({ gone, tone, ticked, over, label, off, onPress, minutes, onMinutes, hint, children }: Props) {
  const btn = useRef<HTMLButtonElement>(null);
  const slice = useRef<SVGPathElement>(null);
  const heart = useRef<SVGCircleElement>(null);
  const shown = useRef(gone);
  const [pull, setPull] = useState<number | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; r: number; unit: number; from: number; on: boolean } | null>(null);
  const dragged = useRef(false);
  const pressedAt = useRef(0);
  const home = minutes !== null;

  const paint = (g: number) => {
    shown.current = g;
    slice.current?.setAttribute("d", slicePath(g));
    heart.current?.setAttribute("r", String(heartRadius(g)));
    btn.current?.style.setProperty("--m", String(maskShare(g)));
  };
  useLayoutEffect(() => {
    const from = shown.current;
    if (calm() || Math.abs(gone - from) < 0.02) {
      paint(gone);
      return;
    }
    let frame = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 420));
      paint(from + (gone - from) * (1 - (1 - k) ** 3));
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // A hidden window gets no frames: be right when it comes back.
    const end = window.setTimeout(() => paint(gone), 480);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(end);
    };
  }, [gone]);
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
      className={`dt-dot dt-dot--${tone}${ticked ? " dt-dot--ticked" : ""}${over !== null ? " dt-dot--over" : ""}${pull !== null ? " dt-dot--pulled" : ""}`}
      data-g="dot"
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
        <circle className="dt-dot__full" cx="100" cy="100" r="100" />
        <path className="dt-dot__gone" ref={slice} />
        <circle className="dt-dot__gone" ref={heart} cx="100" cy="100" r="0" />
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
      <span className="dt-dot__text dt-dot__text--on">{children}</span>
      <span className="dt-dot__text dt-dot__text--off" aria-hidden="true">{children}</span>
    </button>
  );
}
