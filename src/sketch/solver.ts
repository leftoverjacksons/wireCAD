import type { Constraint, Point, Sketch } from './model.js';
import { circleOf, fixedPoints, lineOf, pointIndex, roundOf, sharedEnd } from './model.js';

/**
 * Solves a sketch by least squares.
 *
 * Every constraint contributes one or two residuals — numbers that are zero when
 * it is satisfied — and the solver moves the points and radii until they all
 * are. Levenberg-Marquardt is the method: Gauss-Newton where that converges,
 * damped towards gradient descent where it does not, which is what keeps a
 * half-drawn sketch from flying apart on the first step.
 *
 * Sketches are small — tens of unknowns — so the Jacobian is dense and built by
 * finite differences. That costs one residual evaluation per unknown per
 * iteration and saves hand-differentiating every constraint, which is where a
 * solver of this kind usually goes quietly wrong.
 */

export interface SolveResult {
  points: Point[];
  radii: number[];
  /** True when every constraint is satisfied to `tolerance`. */
  solved: boolean;
  /** Largest single residual left, in millimetres or radians. */
  worst: number;
  iterations: number;
  /** Unknowns the constraints do not pin down. Zero means fully constrained. */
  freedom: number;
  /** Constraints that duplicate or fight others, by count of redundant rows. */
  redundant: number;
}

/** A point being dragged, and where the cursor is asking it to go. */
export interface Pull {
  point: number;
  to: Point;
}

export interface SolveOptions {
  tolerance?: number;
  maxIterations?: number;
  /**
   * Points the cursor is dragging. A pull is a wish, not a rule: it is solved
   * for alongside the constraints and then dropped, so a point goes where it is
   * asked only as far as what holds it allows. A point nothing holds follows the
   * cursor exactly; one on a horizontal line slides along it; one in a fully
   * dimensioned sketch does not move at all.
   */
  pull?: readonly Pull[];
  /**
   * Prefer the solution nearest where the sketch already sits. Constraints leave
   * directions free — "these two edges are equal" holds anywhere along a
   * bisector — and without this the solver is entitled to travel a long way down
   * one of them. Adding a relation should nudge a sketch, not throw it.
   */
  settle?: boolean;
}

const EPSILON = 1e-9;

interface Layout {
  /** Unknown index of each point's U; V follows immediately after. */
  pointAt: number[];
  /** Unknown index of each circle entity's radius, by entity index. */
  radiusAt: Map<number, number>;
  size: number;
  /**
   * Slots the solver may not move: the points a reference pins to the body.
   * They keep their place in the vector, so every residual reads them exactly
   * as it reads any other point, and simply have no column in the Jacobian —
   * nothing can ask them to move, because nothing is ever told that they could.
   */
  fixed: boolean[];
}

function layoutOf(sketch: Sketch): Layout {
  const pointAt = sketch.points.map((_, index) => index * 2);
  let next = sketch.points.length * 2;

  const radiusAt = new Map<number, number>();
  for (const [index, entity] of sketch.entities.entries()) {
    if (entity.kind !== 'circle') continue;
    radiusAt.set(index, next);
    next += 1;
  }

  const fixed = new Array<boolean>(next).fill(false);
  for (const point of fixedPoints(sketch)) {
    const slot = pointAt[point];
    if (slot === undefined) continue;
    fixed[slot] = true;
    fixed[slot + 1] = true;
  }

  return { pointAt, radiusAt, size: next, fixed };
}

function pack(sketch: Sketch, layout: Layout): number[] {
  const x = new Array<number>(layout.size).fill(0);
  for (const [index, point] of sketch.points.entries()) {
    x[layout.pointAt[index]!] = point.u;
    x[layout.pointAt[index]! + 1] = point.v;
  }
  for (const [entity, slot] of layout.radiusAt) {
    x[slot] = circleOf(sketch, entity, 'a circle').radius;
  }
  return x;
}

interface Vec {
  u: number;
  v: number;
}

function at(x: readonly number[], layout: Layout, point: number): Vec {
  const slot = layout.pointAt[point]!;
  return { u: x[slot]!, v: x[slot + 1]! };
}

function direction(x: readonly number[], layout: Layout, sketch: Sketch, line: number): Vec {
  const { a, b } = lineOf(sketch, line, 'a relation');
  const from = at(x, layout, a);
  const to = at(x, layout, b);
  return { u: to.u - from.u, v: to.v - from.v };
}

function sub(a: Vec, b: Vec): Vec {
  return { u: a.u - b.u, v: a.v - b.v };
}

function norm(v: Vec): number {
  return Math.hypot(v.u, v.v);
}

/** Zero when the constraint holds. Two entries for constraints that pin a point. */
function residualsOf(
  constraint: Constraint,
  sketch: Sketch,
  layout: Layout,
  x: readonly number[],
  dimensions: ReadonlyMap<string, number>,
  out: number[],
): void {
  const value = (name: string): number => {
    const found = dimensions.get(name);
    if (found === undefined) throw new Error(`Dimension "${name}" has no value`);
    return found;
  };

  switch (constraint.kind) {
    case 'coincident': {
      const a = at(x, layout, pointIndex(sketch, constraint.a, 'Coincident'));
      const b = at(x, layout, pointIndex(sketch, constraint.b, 'Coincident'));
      out.push(a.u - b.u, a.v - b.v);
      return;
    }
    case 'concentric': {
      const a = at(x, layout, roundOf(sketch, constraint.a, 'Concentric').centre);
      const b = at(x, layout, roundOf(sketch, constraint.b, 'Concentric').centre);
      out.push(a.u - b.u, a.v - b.v);
      return;
    }
    case 'tangent':
      tangentResidual(constraint.a, constraint.b, sketch, layout, x, out);
      return;
    case 'splineTangent':
      // Shapes the spline's poles, and places no point: nothing to solve.
      return;
    case 'horizontal':
      out.push(direction(x, layout, sketch, constraint.line).v);
      return;
    case 'vertical':
      out.push(direction(x, layout, sketch, constraint.line).u);
      return;
    case 'parallel': {
      const d1 = direction(x, layout, sketch, constraint.a);
      const d2 = direction(x, layout, sketch, constraint.b);
      const scale = Math.max(norm(d1) * norm(d2), EPSILON);
      out.push((d1.u * d2.v - d1.v * d2.u) / scale);
      return;
    }
    case 'perpendicular': {
      const d1 = direction(x, layout, sketch, constraint.a);
      const d2 = direction(x, layout, sketch, constraint.b);
      const scale = Math.max(norm(d1) * norm(d2), EPSILON);
      out.push((d1.u * d2.u + d1.v * d2.v) / scale);
      return;
    }
    case 'equal': {
      const d1 = direction(x, layout, sketch, constraint.a);
      const d2 = direction(x, layout, sketch, constraint.b);
      out.push(norm(d1) - norm(d2));
      return;
    }
    case 'pointOnLine': {
      const line = lineOf(sketch, constraint.line, 'Point on line');
      const a = at(x, layout, line.a);
      const b = at(x, layout, line.b);
      const p = at(x, layout, pointIndex(sketch, constraint.point, 'Point on line'));
      const d = { u: b.u - a.u, v: b.v - a.v };
      const scale = Math.max(norm(d), EPSILON);
      out.push((d.u * (p.v - a.v) - d.v * (p.u - a.u)) / scale);
      return;
    }
    case 'midpoint': {
      const line = lineOf(sketch, constraint.line, 'Midpoint');
      const a = at(x, layout, line.a);
      const b = at(x, layout, line.b);
      const p = at(x, layout, pointIndex(sketch, constraint.point, 'Midpoint'));
      out.push(p.u - (a.u + b.u) / 2, p.v - (a.v + b.v) / 2);
      return;
    }
    case 'lockU':
      out.push(at(x, layout, pointIndex(sketch, constraint.point, 'Lock U')).u - value(constraint.dimension));
      return;
    case 'lockV':
      out.push(at(x, layout, pointIndex(sketch, constraint.point, 'Lock V')).v - value(constraint.dimension));
      return;
    case 'distance': {
      const a = at(x, layout, pointIndex(sketch, constraint.a, 'Distance'));
      const b = at(x, layout, pointIndex(sketch, constraint.b, 'Distance'));
      out.push(Math.hypot(b.u - a.u, b.v - a.v) - value(constraint.dimension));
      return;
    }
    case 'horizontalDistance': {
      const a = at(x, layout, pointIndex(sketch, constraint.a, 'Horizontal distance'));
      const b = at(x, layout, pointIndex(sketch, constraint.b, 'Horizontal distance'));
      out.push(b.u - a.u - value(constraint.dimension));
      return;
    }
    case 'verticalDistance': {
      const a = at(x, layout, pointIndex(sketch, constraint.a, 'Vertical distance'));
      const b = at(x, layout, pointIndex(sketch, constraint.b, 'Vertical distance'));
      out.push(b.v - a.v - value(constraint.dimension));
      return;
    }
    case 'lineDistance': {
      const line = lineOf(sketch, constraint.line, 'Distance to a line');
      const a = at(x, layout, line.a);
      const b = at(x, layout, line.b);
      const p = at(x, layout, pointIndex(sketch, constraint.point, 'Distance to a line'));
      const d = { u: b.u - a.u, v: b.v - a.v };
      const scale = Math.max(norm(d), EPSILON);
      // Unsigned: the number says how far, and which side the point is on is
      // whichever it was drawn on, since the solver starts from there.
      out.push(Math.abs(d.u * (p.v - a.v) - d.v * (p.u - a.u)) / scale - value(constraint.dimension));
      return;
    }
    case 'radius': {
      const round = roundOf(sketch, constraint.circle, 'Radius');
      if (round.kind === 'arc') {
        // An arc's radius is how far its start is from its centre; its end is
        // held there by the arc itself.
        const centre = at(x, layout, round.centre);
        out.push(norm(sub(at(x, layout, round.a), centre)) - value(constraint.dimension));
        return;
      }
      out.push(x[layout.radiusAt.get(constraint.circle)!]! - value(constraint.dimension));
      return;
    }
    case 'angle': {
      const d1 = direction(x, layout, sketch, constraint.a);
      const d2 = direction(x, layout, sketch, constraint.b);
      const between = Math.atan2(d1.u * d2.v - d1.v * d2.u, d1.u * d2.u + d1.v * d2.v);
      out.push(between - (value(constraint.dimension) * Math.PI) / 180);
      return;
    }
  }
}

/** A round's radius as the solver currently has it: an arc's is its start's distance out. */
function radiusAt(x: readonly number[], layout: Layout, sketch: Sketch, index: number): number {
  const round = roundOf(sketch, index, 'Tangent');
  if (round.kind === 'arc') return norm(sub(at(x, layout, round.a), at(x, layout, round.centre)));
  return x[layout.radiusAt.get(index)!]!;
}

/**
 * One residual, in two forms.
 *
 * Where the two share an end, the end is where they touch, and what is held is
 * the direction there: a line square to the radius, or two centres in line
 * with the end. That reads only the points, never a radius, so it stays well
 * conditioned however small an arc gets.
 *
 * Elsewhere they touch somewhere unnamed, so what is held is distance: the
 * line a radius from the centre, or the centres the sum or difference of the
 * radii apart — whichever is nearer now, so circles touching from outside stay
 * outside and one inside another stays inside.
 */
function tangentResidual(
  a: number,
  b: number,
  sketch: Sketch,
  layout: Layout,
  x: readonly number[],
  out: number[],
): void {
  const aIsLine = sketch.entities[a]?.kind === 'line';
  const bIsLine = sketch.entities[b]?.kind === 'line';
  if (aIsLine && bIsLine) throw new Error('Tangent needs a circle or an arc, not two lines');
  const [line, round] = bIsLine ? [b, a] : [a, b];
  const shared = sharedEnd(sketch, a, b);

  if (aIsLine || bIsLine) {
    const { a: from, b: to } = lineOf(sketch, line, 'Tangent');
    const p = at(x, layout, from);
    const d = sub(at(x, layout, to), p);
    const centre = at(x, layout, roundOf(sketch, round, 'Tangent').centre);
    if (shared !== null) {
      const radial = sub(at(x, layout, shared), centre);
      out.push((d.u * radial.u + d.v * radial.v) / Math.max(norm(d) * norm(radial), EPSILON));
      return;
    }
    const off = Math.abs(d.u * (centre.v - p.v) - d.v * (centre.u - p.u)) / Math.max(norm(d), EPSILON);
    out.push(off - radiusAt(x, layout, sketch, round));
    return;
  }

  const c1 = at(x, layout, roundOf(sketch, a, 'Tangent').centre);
  const c2 = at(x, layout, roundOf(sketch, b, 'Tangent').centre);
  if (shared !== null) {
    const r1 = sub(at(x, layout, shared), c1);
    const r2 = sub(at(x, layout, shared), c2);
    out.push((r1.u * r2.v - r1.v * r2.u) / Math.max(norm(r1) * norm(r2), EPSILON));
    return;
  }
  const apart = norm(sub(c2, c1));
  const ra = radiusAt(x, layout, sketch, a);
  const rb = radiusAt(x, layout, sketch, b);
  const outside = apart - (ra + rb);
  const inside = apart - Math.abs(ra - rb);
  out.push(Math.abs(outside) <= Math.abs(inside) ? outside : inside);
}

function evaluate(
  sketch: Sketch,
  layout: Layout,
  x: readonly number[],
  dimensions: ReadonlyMap<string, number>,
): number[] {
  const out: number[] = [];
  for (const constraint of sketch.constraints) {
    residualsOf(constraint, sketch, layout, x, dimensions, out);
  }
  // What makes three points an arc: its end on the circle its start is on.
  // Not a rule anybody added, so it is held whatever else the sketch says.
  for (const entity of sketch.entities) {
    if (entity.kind !== 'arc') continue;
    const centre = at(x, layout, entity.centre);
    out.push(norm(sub(at(x, layout, entity.b), centre)) - norm(sub(at(x, layout, entity.a), centre)));
  }
  return out;
}

/** Central differences: two evaluations per unknown, and no derivatives by hand. */
function jacobianOf(
  residuals: (at: readonly number[]) => number[],
  x: number[],
  columns: number,
  rows: number,
  fixed: readonly boolean[],
): number[][] {
  const J: number[][] = Array.from({ length: rows }, () => new Array<number>(columns).fill(0));

  for (let column = 0; column < columns; column++) {
    if (fixed[column] === true) continue;
    const step = 1e-7 * Math.max(1, Math.abs(x[column]!));
    const original = x[column]!;

    x[column] = original + step;
    const forward = residuals(x);
    x[column] = original - step;
    const backward = residuals(x);
    x[column] = original;

    for (let row = 0; row < rows; row++) {
      J[row]![column] = (forward[row]! - backward[row]!) / (2 * step);
    }
  }

  return J;
}

/** Gaussian elimination with partial pivoting; the system is small and dense. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, index) => [...row, b[index]!]);

  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) {
      if (Math.abs(M[row]![column]!) > Math.abs(M[pivot]![column]!)) pivot = row;
    }
    if (Math.abs(M[pivot]![column]!) < 1e-14) return null;
    [M[column], M[pivot]] = [M[pivot]!, M[column]!];

    for (let row = column + 1; row < n; row++) {
      const factor = M[row]![column]! / M[column]![column]!;
      if (factor === 0) continue;
      for (let k = column; k <= n; k++) M[row]![k] = M[row]![k]! - factor * M[column]![k]!;
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = M[row]![n]!;
    for (let k = row + 1; k < n; k++) sum -= M[row]![k]! * x[k]!;
    x[row] = sum / M[row]![row]!;
  }
  return x;
}

/** Row-reduces a copy of the Jacobian to count independent constraints. */
function rankOf(J: readonly number[][], columns: number): number {
  const M = J.map((row) => [...row]);
  let rank = 0;

  for (let column = 0; column < columns && rank < M.length; column++) {
    let pivot = -1;
    let best = 1e-8;
    for (let row = rank; row < M.length; row++) {
      if (Math.abs(M[row]![column]!) > best) {
        best = Math.abs(M[row]![column]!);
        pivot = row;
      }
    }
    if (pivot < 0) continue;

    [M[rank], M[pivot]] = [M[pivot]!, M[rank]!];
    for (let row = 0; row < M.length; row++) {
      if (row === rank) continue;
      const factor = M[row]![column]! / M[rank]![column]!;
      if (factor === 0) continue;
      for (let k = column; k < columns; k++) M[row]![k] = M[row]![k]! - factor * M[rank]![k]!;
    }
    rank += 1;
  }

  return rank;
}

export function solveSketch(
  sketch: Sketch,
  dimensions: ReadonlyMap<string, number>,
  options: SolveOptions = {},
): SolveResult {
  const tolerance = options.tolerance ?? 1e-9;
  const maxIterations = options.maxIterations ?? 200;

  const layout = layoutOf(sketch);
  const x = pack(sketch, layout);

  const unpack = (rows: number, iterations: number, worst: number, solved: boolean): SolveResult => {
    const J =
      rows === 0
        ? []
        : jacobianOf(
            (at) => evaluate(sketch, layout, at, dimensions),
            x,
            layout.size,
            rows,
            layout.fixed,
          );
    const rank = rows === 0 ? 0 : rankOf(J, layout.size);
    return {
      points: sketch.points.map((_, index) => ({
        u: x[layout.pointAt[index]!]!,
        v: x[layout.pointAt[index]! + 1]!,
      })),
      radii: sketch.entities.map((entity, index) => {
        if (entity.kind === 'circle') return x[layout.radiusAt.get(index)!]!;
        if (entity.kind === 'arc') {
          return norm(sub(at(x, layout, entity.a), at(x, layout, entity.centre)));
        }
        return 0;
      }),
      solved,
      worst,
      iterations,
      freedom: Math.max(layout.size - layout.fixed.filter(Boolean).length - rank, 0),
      redundant: Math.max(rows - rank, 0),
    };
  };

  let residual = evaluate(sketch, layout, x, dimensions);
  const rows = residual.length;
  if (rows === 0) return unpack(0, 0, 0, true);

  const worstOf = (r: readonly number[]): number => r.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

  // Two passes when settling. The first carries a weak pull towards the starting
  // configuration, which picks the nearest solution out of the ones available;
  // the second drops it and drives the constraints the rest of the way home, from
  // a starting point already close enough that it has nowhere far to go.
  //
  // A drag works the same way, and for the same reason: the cursor's pull joins
  // the first pass as one more thing to satisfy, and the second pass, with the
  // pull gone, puts the constraints exactly right again from wherever that
  // landed. What the drag could not have is dropped rather than approximated.
  const start = [...x];
  // A point the body places cannot be dragged: the wish would have nothing to
  // move and would only keep the solver from ever calling itself done.
  const dragging = (options.pull ?? []).filter(
    (wish) => layout.fixed[layout.pointAt[wish.point] ?? -1] !== true,
  );
  const settling = options.settle ?? true;
  const passes: Array<{ weight: number; pull: readonly Pull[] }> =
    dragging.length > 0
      ? [{ weight: SETTLE_WEIGHT, pull: dragging }, { weight: 0, pull: [] }]
      : settling
        ? [{ weight: SETTLE_WEIGHT, pull: [] }, { weight: 0, pull: [] }]
        : [{ weight: 0, pull: [] }];
  let iterations = 0;

  for (const pass of passes) {
    iterations += run(
      sketch,
      layout,
      x,
      dimensions,
      rows,
      start,
      pass.weight,
      pass.pull,
      tolerance,
      maxIterations,
    );
  }

  residual = evaluate(sketch, layout, x, dimensions);
  const worst = worstOf(residual);
  return unpack(rows, iterations, worst, worst <= Math.max(tolerance, 1e-7));
}

/** How hard the first pass pulls back towards where the sketch already was. */
const SETTLE_WEIGHT = 0.1;
/** How hard a dragged point is pulled towards the cursor, against everything else. */
const PULL_WEIGHT = 1;

function run(
  sketch: Sketch,
  layout: Layout,
  x: number[],
  dimensions: ReadonlyMap<string, number>,
  rows: number,
  start: readonly number[],
  weight: number,
  pull: readonly Pull[],
  tolerance: number,
  maxIterations: number,
): number {
  const worstOf = (r: readonly number[]): number => r.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const costOf = (r: readonly number[]): number => r.reduce((sum, v) => sum + v * v, 0);

  // What is being dragged is not also asked to stay where it was: the pull
  // towards the starting point keeps everything else from wandering, and over a
  // dragged point it would only water the drag down.
  const held = new Set<number>();
  for (const wish of pull) {
    const slot = layout.pointAt[wish.point];
    if (slot === undefined) continue;
    held.add(slot);
    held.add(slot + 1);
  }

  /** Constraint residuals, the pull towards the starting point, then the drag. */
  const full = (at: readonly number[]): number[] => {
    const r = evaluate(sketch, layout, at, dimensions);
    if (weight !== 0) {
      for (let i = 0; i < layout.size; i++) {
        r.push(held.has(i) ? 0 : weight * (at[i]! - start[i]!));
      }
    }
    for (const wish of pull) {
      const slot = layout.pointAt[wish.point];
      if (slot === undefined) continue;
      r.push(PULL_WEIGHT * (at[slot]! - wish.to.u), PULL_WEIGHT * (at[slot + 1]! - wish.to.v));
    }
    return r;
  };

  const height = (weight === 0 ? rows : rows + layout.size) + pull.length * 2;

  // What counts as done. Without a drag it is the constraints alone, so a
  // sketch that already holds stops where it is. With one, the cursor's wish is
  // part of what is being solved, or the first step would never be taken.
  const done = (at: readonly number[]): boolean =>
    pull.length === 0
      ? worstOf(evaluate(sketch, layout, at, dimensions)) <= tolerance
      : worstOf(full(at)) <= tolerance;
  let residual = full(x);
  let cost = costOf(residual);
  let lambda = 1e-3;
  let iterations = 0;

  while (iterations < maxIterations && !done(x)) {
    iterations += 1;

    const J = jacobianOf(full, x, layout.size, height, layout.fixed);

    // Normal equations: (JtJ + lambda * diag(JtJ)) step = -Jt r.
    const JtJ: number[][] = Array.from({ length: layout.size }, () =>
      new Array<number>(layout.size).fill(0),
    );
    const Jtr = new Array<number>(layout.size).fill(0);
    for (let row = 0; row < height; row++) {
      for (let i = 0; i < layout.size; i++) {
        const value = J[row]![i]!;
        if (value === 0) continue;
        Jtr[i] = Jtr[i]! + value * residual[row]!;
        for (let k = i; k < layout.size; k++) {
          JtJ[i]![k] = JtJ[i]![k]! + value * J[row]![k]!;
        }
      }
    }
    for (let i = 0; i < layout.size; i++) {
      for (let k = 0; k < i; k++) JtJ[i]![k] = JtJ[k]![i]!;
    }

    // Damping has to be uniform, not scaled by each diagonal. An unknown no
    // constraint touches has a zero diagonal, so scaling by it would leave that
    // direction undamped and singular — which is precisely how a sketch ends up
    // sliding a long way down a direction nothing was holding. Damped evenly, a
    // free direction has nothing pushing it and simply stays put.
    let scale = 1e-9;
    for (let i = 0; i < layout.size; i++) scale = Math.max(scale, JtJ[i]![i]!);

    let accepted = false;
    for (let attempt = 0; attempt < 12 && !accepted; attempt++) {
      const A = JtJ.map((row, i) => {
        const copy = [...row];
        copy[i] = copy[i]! + lambda * scale;
        return copy;
      });

      const step = solveLinear(A, Jtr.map((value) => -value));
      if (step === null) {
        lambda *= 10;
        continue;
      }

      const trial = x.map((value, index) => value + step[index]!);
      const trialResidual = full(trial);
      const trialCost = costOf(trialResidual);

      if (trialCost < cost) {
        for (let i = 0; i < layout.size; i++) x[i] = trial[i]!;
        residual = trialResidual;
        cost = trialCost;
        lambda = Math.max(lambda / 3, 1e-12);
        accepted = true;
      } else {
        lambda *= 3;
      }
    }

    if (!accepted) break;
  }

  return iterations;
}
