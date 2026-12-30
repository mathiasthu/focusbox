/** Distances in segments, velocity in segments per second. */
export const limitFilter = (index: number) => Math.max(0, Math.min(2, index));

/** Let the lens follow the finger just past the ends of its track. */
export function filterPosition(position: number) {
  const edge = limitFilter(position);
  const extra = position - edge;
  return edge + extra / (3 + 12 * Math.abs(extra));
}

/** A short flick can cross one boundary. A reversal near home never throws it past home. */
export function releaseFilter(position: number, start: number, velocity: number) {
  const distance = position - start;
  if (Math.abs(distance) < .2) return start;
  const projection = Math.sign(velocity) * Math.min(.32, Math.abs(velocity) * .075);
  return Math.round(limitFilter(position + projection));
}

/** Critical damping retains velocity when a user changes direction during a glide. */
export function settleFilter(x: number, speed: number, target: number, seconds: number) {
  const rate = 2 * Math.PI / .12;
  const decay = Math.exp(-rate * seconds);
  const offset = x - target;
  const travel = (speed + rate * offset) * seconds;
  return { x: target + (offset + travel) * decay, speed: (speed - rate * travel) * decay };
}
