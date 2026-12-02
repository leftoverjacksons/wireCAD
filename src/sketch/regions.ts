import type { Line, Point, Sketch } from './model.js';

/**
 * A closed area a sketch's entities bound. A sketch is no longer one profile:
 * it can hold several loops and circles, and which of them is a hole in which
 * is decided by where they sit, not by the order they were drawn.
 */
export type Region =
  | { kind: 'circle'; entity: number; centre: number }
  | { kind: 'loop'; entities: number[]; points: number[] };

/**
 * A run of lines that does not close: a curve, not an outline. It bounds no
 * material, so it makes no face; it is what a surface is extruded from.
 *
 * It runs the way its first-drawn line was drawn. Which way a curve runs is
 * which way a surface swept from it faces, so it must not depend on which end
 * a walk happened to start from: drawing the curve the other way round is how
 * a sheet is turned over.
 */
export interface Chain {
  entities: number[];
  /** In order along the chain, one more than its edges. */
  points: number[];
}

/**
 * The closed regions the sketch bounds.
 *
 * Every circle is a region of its own. Lines that close form loops: each point
 * on one joins exactly two lines, which is what makes the walk below
 * unambiguous and what a face can be built from. Lines that do not close are
 * chains, returned by `chainsOf`, not guessed shut. A branch is reported:
 * three lines at a point is neither an outline nor a curve.
 */
export function regionsOf(sketch: Sketch): Region[] {
  return partsOf(sketch).regions;
}

/** The open curves the sketch holds, as runs of lines from one loose end to the other. */
export function chainsOf(sketch: Sketch): Chain[] {
  return partsOf(sketch).chains;
}

function partsOf(sketch: Sketch): { regions: Region[]; chains: Chain[] } {
  const regions: Region[] = [];
  const chains: Chain[] = [];
  const lineIndices: number[] = [];

  for (const [index, entity] of sketch.entities.entries()) {
    if (entity.kind === 'circle') regions.push({ kind: 'circle', entity: index, centre: entity.centre });
    // An edge of the body laid in to measure from bounds nothing: a profile is
    // made of what was drawn, not of what it was drawn against.
    else if (entity.reference !== true) lineIndices.push(index);
  }

  const meeting = new Map<number, number[]>();
  for (const index of lineIndices) {
    const line = sketch.entities[index] as Line;
    if (line.a === line.b) throw new Error(`Edge ${index + 1} starts and ends at the same point`);
    for (const point of [line.a, line.b]) {
      const list = meeting.get(point);
      if (list === undefined) meeting.set(point, [index]);
      else list.push(index);
    }
  }

  for (const [point, list] of meeting) {
    if (list.length > 2) {
      throw new Error(`Point ${point + 1} joins ${list.length} edges, and a profile cannot branch`);
    }
  }

  const walked = new Set<number>();

  // Open chains first, each walked from one of its two loose ends, so that
  // what is left over afterwards can only be closed loops.
  for (const [end, list] of meeting) {
    if (list.length !== 1 || walked.has(list[0]!)) continue;
    const points = [end];
    const entities: number[] = [];
    let at = end;
    let next: number | undefined = list[0];
    while (next !== undefined) {
      walked.add(next);
      entities.push(next);
      const line = sketch.entities[next] as Line;
      at = line.a === at ? line.b : line.a;
      points.push(at);
      next = meeting.get(at)!.find((index) => !walked.has(index));
    }
    const first = Math.min(...entities);
    const position = entities.indexOf(first);
    const drawn = sketch.entities[first] as Line;
    if (points[position] !== drawn.a) {
      points.reverse();
      entities.reverse();
    }
    chains.push({ entities, points });
  }

  for (const start of lineIndices) {
    if (walked.has(start)) continue;

    const first = sketch.entities[start] as Line;
    const points = [first.a];
    const entities = [start];
    walked.add(start);

    let at = first.b;
    while (at !== points[0]) {
      points.push(at);
      const next = meeting.get(at)!.find((index) => !walked.has(index));
      if (next === undefined) throw new Error('These edges do not close into a loop');
      walked.add(next);
      entities.push(next);
      const line = sketch.entities[next] as Line;
      at = line.a === at ? line.b : line.a;
    }

    if (points.length < 3) throw new Error('A closed loop needs at least three edges');
    regions.push({ kind: 'loop', entities, points });
  }

  return { regions, chains };
}

/**
 * Twice the area the points enclose, positive when they run anticlockwise.
 *
 * Which way round a loop runs is not something a drawing decides — you can
 * trace a rectangle either way — but a face needs its boundary anticlockwise
 * and its holes clockwise, so the sign is what tells a wire which it is.
 */
export function signedArea(points: readonly Point[]): number {
  let total = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    total += points[j]!.u * points[i]!.v - points[i]!.u * points[j]!.v;
  }
  return total;
}

/**
 * A point on the region's own boundary. A boundary point is what places one
 * region inside another: a centre would not, because the centre of the outer of
 * two circles about the same point lies inside the inner one as well.
 */
function representative(region: Region, points: readonly Point[], radii: readonly number[]): Point {
  if (region.kind !== 'circle') return points[region.points[0]!]!;
  const centre = points[region.centre]!;
  return { u: centre.u + radii[region.entity]!, v: centre.v };
}

function contains(
  region: Region,
  at: Point,
  points: readonly Point[],
  radii: readonly number[],
): boolean {
  if (region.kind === 'circle') {
    const centre = points[region.centre]!;
    return Math.hypot(at.u - centre.u, at.v - centre.v) < radii[region.entity]!;
  }

  // Even-odd ray cast along +U.
  let inside = false;
  const loop = region.points;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = points[loop[i]!]!;
    const b = points[loop[j]!]!;
    if (a.v > at.v === b.v > at.v) continue;
    if (at.u < ((b.u - a.u) * (at.v - a.v)) / (b.v - a.v) + a.u) inside = !inside;
  }
  return inside;
}

export interface Nesting {
  /** Index into the region list of the region bounding this face. */
  outer: number;
  /** Regions immediately inside it, which become holes. */
  holes: number[];
}

/**
 * Sorts regions into faces and the holes in them.
 *
 * Depth is how many regions a region sits inside. An even depth bounds material
 * and an odd one takes it away, so a ring drawn inside a hole is solid again —
 * the rule everyone already expects from nested outlines.
 */
export function nestRegions(
  regions: readonly Region[],
  points: readonly Point[],
  radii: readonly number[],
): Nesting[] {
  const depth: number[] = [];
  const parent: number[] = [];

  for (const [index, region] of regions.entries()) {
    const at = representative(region, points, radii);
    let deepest = -1;
    let count = 0;

    for (const [other, candidate] of regions.entries()) {
      if (other === index) continue;
      if (!contains(candidate, at, points, radii)) continue;
      count += 1;
      if (deepest < 0 || containedIn(candidate, regions[deepest]!, points, radii)) deepest = other;
    }

    depth[index] = count;
    parent[index] = deepest;
  }

  const faces: Nesting[] = [];
  const slot = new Map<number, number>();
  for (const [index] of regions.entries()) {
    if (depth[index]! % 2 !== 0) continue;
    slot.set(index, faces.length);
    faces.push({ outer: index, holes: [] });
  }

  for (const [index] of regions.entries()) {
    if (depth[index]! % 2 === 0) continue;
    const owner = slot.get(parent[index]!);
    if (owner === undefined) continue;
    faces[owner]!.holes.push(index);
  }

  return faces;
}

/** True when `inner` sits inside `outer`, used to find the closest container. */
function containedIn(
  inner: Region,
  outer: Region,
  points: readonly Point[],
  radii: readonly number[],
): boolean {
  return contains(outer, representative(inner, points, radii), points, radii);
}
