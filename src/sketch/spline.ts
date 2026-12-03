import type { Entity, Point, Sketch } from './model.js';
import { sharedEnds } from './model.js';

/**
 * A spline's shape from the points it passes through.
 *
 * The sketch decides the shape, and the kernel is handed exactly that shape:
 * the curve is a chain of cubic Béziers worked out here, and the same poles go
 * to OpenCascade as one B-spline. What is drawn while sketching is then what
 * gets built, rather than the kernel's own interpolation of the same points,
 * which would agree only roughly.
 *
 * The chain is a centripetal Catmull–Rom spline (Yuksel, Schaefer and Keyser,
 * 2011). It passes through every point, its tangent turns smoothly through each,
 * and unlike the uniform kind it never loops or overshoots where points crowd
 * together, which is what a hand placing points does.
 */

const ALPHA = 0.5;
const TINY = 1e-9;

function lerp(a: Point, b: Point, t: number): Point {
  return { u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t };
}

/**
 * The inner two poles of the Bézier from `p1` to `p2`, given the points either
 * side of them.
 */
function innerPoles(p0: Point, p1: Point, p2: Point, p3: Point): [Point, Point] {
  const d1 = Math.hypot(p1.u - p0.u, p1.v - p0.v) ** ALPHA;
  const d2 = Math.hypot(p2.u - p1.u, p2.v - p1.v) ** ALPHA;
  const d3 = Math.hypot(p3.u - p2.u, p3.v - p2.v) ** ALPHA;
  if (d2 < TINY) return [p1, p2];
  const b1 =
    d1 < TINY
      ? lerp(p1, p2, 1 / 3)
      : {
          u: (d1 * d1 * p2.u - d2 * d2 * p0.u + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1.u) / (3 * d1 * (d1 + d2)),
          v: (d1 * d1 * p2.v - d2 * d2 * p0.v + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1.v) / (3 * d1 * (d1 + d2)),
        };
  const b2 =
    d3 < TINY
      ? lerp(p2, p1, 1 / 3)
      : {
          u: (d3 * d3 * p1.u - d2 * d2 * p3.u + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2.u) / (3 * d3 * (d3 + d2)),
          v: (d3 * d3 * p1.v - d2 * d2 * p3.v + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2.v) / (3 * d3 * (d3 + d2)),
        };
  return [b1, b2];
}

/**
 * Every pole of the chain of Béziers through `through`, in order: one segment
 * per gap, so three per gap and one more, and the first and last are the ends.
 * Closed, the curve runs on from the last point back to the first, and the
 * last pole is the first point again.
 */
/**
 * An end held to a direction: the spline leaves the end along `away`, a unit
 * vector, and `weight` scales how far its handle reaches that way.
 */
export interface EndHold {
  away: Point;
  weight: number;
}

/** What each end of an open spline is held to, if anything. */
export interface SplineEnds {
  start?: EndHold;
  end?: EndHold;
}

export function polesOf(through: readonly Point[], closed: boolean, ends: SplineEnds = {}): Point[] {
  const n = through.length;
  if (n < 2) return [...through];
  const at = (i: number): Point => {
    if (closed) return through[((i % n) + n) % n]!;
    // Past an open end, a point mirrored through the end: the curve leaves
    // heading for its neighbour, and bends no more than the points ask.
    if (i < 0) return { u: 2 * through[0]!.u - through[1]!.u, v: 2 * through[0]!.v - through[1]!.v };
    if (i >= n) {
      const last = through[n - 1]!;
      const before = through[n - 2]!;
      return { u: 2 * last.u - before.u, v: 2 * last.v - before.v };
    }
    return through[i]!;
  };
  const gaps = closed ? n : n - 1;
  const out: Point[] = [at(0)];
  for (let i = 0; i < gaps; i++) {
    const [b1, b2] = innerPoles(at(i - 1), at(i), at(i + 1), at(i + 2));
    out.push(b1, b2, at(i + 1));
  }
  // A held end's handle is turned to the direction it is held to, and
  // lengthened by its weight: at 1 it reaches a third of the way to the next
  // point, as far as a curve through evenly spaced points would. Only the pole
  // beside the end moves, so the curve stays smooth through every point it
  // passes and bends only near the end that was held.
  if (!closed) {
    const hold = (end: number, beside: number, next: number, given: EndHold | undefined) => {
      if (given === undefined || !(given.weight > 0)) return;
      const from = out[end]!;
      const reach = (Math.hypot(out[next]!.u - from.u, out[next]!.v - from.v) / 3) * given.weight;
      out[beside] = { u: from.u + given.away.u * reach, v: from.v + given.away.v * reach };
    };
    const last = out.length - 1;
    hold(0, 1, 3, ends.start);
    hold(last, last - 1, last - 3, ends.end);
  }
  return out;
}

/**
 * Which way the curve goes on from `shared`, past the end of a line or an arc
 * that stops there: straight on for a line, on round for an arc. A spline held
 * tangent to it leaves along this, so the two run into each other smoothly
 * rather than meeting at a corner or doubling back.
 */
function onwardFrom(entity: Entity | undefined, shared: number, points: readonly Point[]): Point | null {
  let u = 0;
  let v = 0;
  if (entity?.kind === 'line') {
    const other = entity.a === shared ? entity.b : entity.a;
    u = points[shared]!.u - points[other]!.u;
    v = points[shared]!.v - points[other]!.v;
  } else if (entity?.kind === 'arc') {
    // An arc runs anticlockwise from a to b: on past b it keeps turning that
    // way, and back past a it turns the other.
    const centre = points[entity.centre]!;
    const sign = shared === entity.b ? 1 : -1;
    u = -(points[shared]!.v - centre.v) * sign;
    v = (points[shared]!.u - centre.u) * sign;
  } else {
    return null;
  }
  const length = Math.hypot(u, v);
  return length < TINY ? null : { u: u / length, v: v / length };
}

/**
 * What the sketch's rules hold the ends of the spline at `index` to: each
 * `splineTangent` naming it, with the weight its dimension has now. A rule
 * whose two no longer share an end holds nothing; the node says so when it is
 * built (`src/nodes/constrained.ts`).
 */
export function endHolds(
  sketch: Sketch,
  index: number,
  points: readonly Point[],
  dimensions: ReadonlyMap<string, number>,
): SplineEnds {
  const spline = sketch.entities[index];
  if (spline?.kind !== 'spline' || spline.a === spline.b) return {};
  const ends: SplineEnds = {};
  for (const rule of sketch.constraints) {
    if (rule.kind !== 'splineTangent' || rule.a !== index) continue;
    const shared = rule.point;
    if (!sharedEnds(sketch, rule.a, rule.b).includes(shared)) continue;
    const away = onwardFrom(sketch.entities[rule.b], shared, points);
    if (away === null) continue;
    const hold = { away, weight: dimensions.get(rule.dimension) ?? 1 };
    if (shared === spline.a) ends.start = hold;
    else if (shared === spline.b) ends.end = hold;
  }
  return ends;
}

/** A point on one cubic Bézier, by de Casteljau. */
function onBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const a = lerp(p0, p1, t);
  const b = lerp(p1, p2, t);
  const c = lerp(p2, p3, t);
  return lerp(lerp(a, b, t), lerp(b, c, t), t);
}

/**
 * Points along the curve, both ends included and exact: for drawing it,
 * hitting it, and the outlines that decide which loop holds which.
 */
export function splineSamples(
  through: readonly Point[],
  closed: boolean,
  ends: SplineEnds = {},
  perGap = 16,
): Point[] {
  const poles = polesOf(through, closed, ends);
  if (poles.length < 4) return poles.map((p) => ({ ...p }));
  const out: Point[] = [{ ...poles[0]! }];
  for (let k = 0; k + 3 < poles.length; k += 3) {
    for (let step = 1; step <= perGap; step++) {
      out.push(onBezier(poles[k]!, poles[k + 1]!, poles[k + 2]!, poles[k + 3]!, step / perGap));
    }
    // The segment's end exactly where it is, not where rounding left it.
    out[out.length - 1] = { ...poles[k + 3]! };
  }
  return out;
}
