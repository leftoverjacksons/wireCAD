import type { Point } from './model.js';

/**
 * An arc's shape from its three points: it runs anticlockwise about its centre
 * from its start to its end, in the sketch plane's own U/V axes.
 *
 * Anticlockwise always, so three points name one arc and never its complement:
 * which way round is part of what was drawn, the way a line's two ends are.
 */

/** How far the arc turns, in radians: more than zero, at most a full turn. */
export function sweepOf(centre: Point, start: Point, end: Point): number {
  const from = Math.atan2(start.v - centre.v, start.u - centre.u);
  const to = Math.atan2(end.v - centre.v, end.u - centre.u);
  let sweep = to - from;
  while (sweep <= 1e-12) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  return sweep;
}

export function radiusOf(centre: Point, start: Point): number {
  return Math.hypot(start.u - centre.u, start.v - centre.v);
}

/** The point halfway round, on the start's radius: what a three-point arc is built through. */
export function midpointOf(centre: Point, start: Point, end: Point): Point {
  const from = Math.atan2(start.v - centre.v, start.u - centre.u);
  const angle = from + sweepOf(centre, start, end) / 2;
  const radius = radiusOf(centre, start);
  return { u: centre.u + radius * Math.cos(angle), v: centre.v + radius * Math.sin(angle) };
}

/**
 * Points along the arc, start and end included, about every `step` radians:
 * for drawing it, and for the outlines that decide which loop holds which.
 */
export function samplesOf(centre: Point, start: Point, end: Point, step = Math.PI / 24): Point[] {
  const from = Math.atan2(start.v - centre.v, start.u - centre.u);
  const sweep = sweepOf(centre, start, end);
  const radius = radiusOf(centre, start);
  const count = Math.max(2, Math.ceil(sweep / step));
  const out: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const angle = from + (sweep * i) / count;
    out.push({ u: centre.u + radius * Math.cos(angle), v: centre.v + radius * Math.sin(angle) });
  }
  // The ends exactly where they are, not where the circle through the start
  // puts them: the solver holds them on one radius, but only to a tolerance.
  out[0] = { ...start };
  out[out.length - 1] = { ...end };
  return out;
}

/**
 * The centre of the arc that starts and ends where given and passes through
 * `through`, and whether it runs anticlockwise from start to end through it.
 * Null when the three lie on a line, which no arc passes through.
 */
export function arcThrough(
  start: Point,
  end: Point,
  through: Point,
): { centre: Point; anticlockwise: boolean } | null {
  const ax = start.u;
  const ay = start.v;
  const bx = through.u;
  const by = through.v;
  const cx = end.u;
  const cy = end.v;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const centre = {
    u: (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d,
    v: (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d,
  };
  // Start, through, end turning left means anticlockwise.
  const turn = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return { centre, anticlockwise: turn > 0 };
}
