import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { filterPosition, limitFilter, releaseFilter, settleFilter } from "../lib/filterGesture";
import { noteGesture, type NoteGesture } from "../lib/noteGesture";
import { CircleCheckIcon, CircleIcon, ListIcon } from "./icons";

const filters = ["All", "Open", "Done"] as const;
const icons = [ListIcon, CircleIcon, CircleCheckIcon];
export type Filter = (typeof filters)[number];

interface Props {
  value: Filter;
  onSelect: (filter: Filter) => void;
}

interface Press {
  id: number;
  start: number;
  anchor: number;
  x: number;
  y: number;
  width: number;
  last: number;
  time: number;
  speed: number;
  gesture: NoteGesture;
}

type Input = PointerEvent<HTMLDivElement>;

/** Only commit the filter on release. A drag must not scroll the list or clear a search. */
export default function PhoneFilter({ value, onSelect }: Props) {
  const index = filters.indexOf(value);
  const group = useRef<HTMLDivElement>(null);
  const lens = useRef<HTMLSpanElement>(null);
  const press = useRef<Press | null>(null);
  const suppressClick = useRef(false);
  const motion = useRef({ x: index, speed: 0, frame: 0 });

  // In segment widths so resizing doesn't invalidate the resting position.
  function paint(x: number) {
    if (!group.current || !lens.current) return;
    motion.current.x = x;
    lens.current.style.transform = "translate3d(" + x * 100 + "%,0,0)";
    const nearest = String(Math.round(limitFilter(x)));
    if (group.current.dataset.over !== nearest) group.current.dataset.over = nearest;
  }

  function stop() {
    cancelAnimationFrame(motion.current.frame);
    motion.current.frame = 0;
  }

  function settle(target: number, speed = motion.current.speed, instant = false) {
    stop();
    const m = motion.current;
    m.speed = Math.max(-6, Math.min(6, speed));
    if (instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches || m.x === target) {
      m.speed = 0;
      return paint(target);
    }
    let last = performance.now();
    function step(time: number) {
      const next = settleFilter(m.x, m.speed, target, Math.max(0, time - last) / 1000);
      last = time;
      if (Math.abs(next.x - target) < .002 && Math.abs(next.speed) < .09) {
        m.speed = m.frame = 0;
        paint(target);
      } else {
        m.speed = next.speed;
        paint(next.x);
        m.frame = requestAnimationFrame(step);
      }
    }
    m.frame = requestAnimationFrame(step);
  }

  function cancel() {
    if (!press.current) return;
    press.current = null;
    suppressClick.current = true;
    group.current?.removeAttribute("data-held");
    settle(index, 0);
  }

  useLayoutEffect(() => {
    settle(index);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      stop();
    };
  }, [index]);

  function start(e: Input) {
    if (!e.isPrimary) return cancel();
    if (e.button !== 0 || press.current) return;
    const row = e.currentTarget;
    const bounds = lens.current!.getBoundingClientRect();
    const relative = (e.clientX - bounds.left) / bounds.width;
    const hit = limitFilter(Math.floor(motion.current.x + relative));
    // Grab a moving lens where it actually is. A press on a different label lifts it there.
    const grab = relative >= 0 && relative <= 1;
    press.current = {
      id: e.pointerId, start: hit, anchor: grab ? motion.current.x : hit,
      x: e.clientX, y: e.clientY, width: bounds.width, last: e.clientX,
      time: e.timeStamp, speed: 0, gesture: "tap",
    };
    suppressClick.current = false;
    if (e.isTrusted) row.setPointerCapture(e.pointerId);
    row.dataset.held = "true";
    if (grab) stop();
    else settle(hit);
  }

  function move(e: Input) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    const dx = e.clientX - p.x;
    p.gesture = noteGesture(p.gesture, dx, e.clientY - p.y, 4);
    if (p.gesture === "scroll") return cancel();
    if (p.gesture !== "swipe") return;
    stop();
    const dt = e.timeStamp - p.time;
    if (dt > 0 && e.clientX !== p.last) {
      const speed = 1000 * (e.clientX - p.last) / (dt * p.width);
      p.speed = .35 * p.speed + .65 * speed;
      p.last = e.clientX;
      p.time = e.timeStamp;
    }
    paint(filterPosition(p.anchor + dx / p.width));
  }

  function finish(e: Input) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    move(e);
    if (!press.current) return;
    if (Math.abs(e.clientY - p.y) > 55) return cancel();
    press.current = null;
    suppressClick.current = true;
    e.currentTarget.removeAttribute("data-held");
    const speed = e.timeStamp - p.time > 70 ? 0 : p.speed;
    const next = p.gesture === "tap" ? p.start
      : releaseFilter(p.anchor + (e.clientX - p.x) / p.width, p.start, speed);
    settle(next, speed);
    if (p.gesture === "tap" || next !== index) onSelect(filters[next]);
  }

  function lose(e: Input) {
    if (press.current?.id === e.pointerId) cancel();
  }

  function select(i: number) {
    cancel();
    settle(i, 0, true);
    onSelect(filters[i]);
  }

  function navigate(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    if (e.key === "Escape") return cancel();
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = e.key === "Home" ? 0 : e.key === "End" ? 2 : limitFilter(i + (e.key === "ArrowLeft" ? -1 : 1));
    group.current?.querySelectorAll("button")[next]?.focus({ preventScroll: true });
    select(next);
  }

  return (
    <div className="mobile-notes__glass mobile-notes__filters" role="group" aria-label="Show items" ref={group}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={lose} onLostPointerCapture={lose}>
      <span className="phone-lens" aria-hidden="true" ref={lens}><i /></span>
      {filters.map((name, i) => {
        const Glyph = icons[i];
        return (
          <button key={name} type="button" aria-pressed={value === name}
            onClick={(e) => {
              // A click can follow pointerup. Keyboard and assistive clicks stand alone.
              if (e.detail === 0 || !suppressClick.current) select(i);
            }}
            onKeyDown={(e) => navigate(e, i)}>
            <Glyph size={18} strokeWidth={2.15} /><span>{name}</span>
          </button>
        );
      })}
    </div>
  );
}
