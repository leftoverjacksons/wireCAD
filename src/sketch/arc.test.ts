import { describe, expect, it } from 'vitest';
import { arcThrough, midpointOf, radiusOf, samplesOf, sweepOf } from './arc.js';
import { removeParts } from './draw.js';
import { decodeSketch, encodeSketch, type Sketch } from './model.js';
import { outlineOf, regionsOf, signedArea } from './regions.js';
import { solveSketch } from './solver.js';

const O = { u: 0, v: 0 };
const E = { u: 10, v: 0 };
const N = { u: 0, v: 10 };
const W = { u: -10, v: 0 };

describe('an arc from its three points', () => {
  it('turns anticlockwise from its start to its end', () => {
    expect(sweepOf(O, E, N)).toBeCloseTo(Math.PI / 2, 12);
    // The other way round is the rest of the circle, not the same quarter.
    expect(sweepOf(O, N, E)).toBeCloseTo((3 * Math.PI) / 2, 12);
  });

  it('is halfway round at its midpoint', () => {
    const mid = midpointOf(O, E, W);
    expect(mid.u).toBeCloseTo(0, 12);
    expect(mid.v).toBeCloseTo(10, 12);
    expect(radiusOf(O, E)).toBe(10);
  });

  it('is sampled from its start to its end exactly', () => {
    const samples = samplesOf(O, E, W);
    expect(samples[0]).toEqual(E);
    expect(samples.at(-1)).toEqual(W);
    for (const p of samples) expect(Math.hypot(p.u, p.v)).toBeCloseTo(10, 9);
  });

  it('is found from three points it passes through, and which way it runs', () => {
    const found = arcThrough(E, W, N);
    expect(found?.centre.u).toBeCloseTo(0, 9);
    expect(found?.centre.v).toBeCloseTo(0, 9);
    expect(found?.anticlockwise).toBe(true);
    expect(arcThrough(E, W, { u: 0, v: -10 })?.anticlockwise).toBe(false);
    expect(arcThrough(E, W, O)).toBeNull();
  });
});

describe('an arc in a sketch', () => {
  /** A half disc: the line along the bottom and the arc over the top. */
  const halfDisc = (): Sketch => ({
    points: [O, E, W],
    entities: [
      { kind: 'line', a: 2, b: 1 },
      { kind: 'arc', centre: 0, a: 1, b: 2 },
    ],
    constraints: [],
  });

  it('survives being written and read back', () => {
    const sketch = halfDisc();
    const { points, entities, constraints } = encodeSketch(sketch);
    expect(decodeSketch(points, entities, constraints)).toEqual(sketch);
  });

  it('closes a loop with a line, and its outline bulges where the arc does', () => {
    const sketch = halfDisc();
    const [region] = regionsOf(sketch);
    expect(region?.kind).toBe('loop');
    const outline = outlineOf(region as { entities: number[]; points: number[] }, sketch.entities, sketch.points);
    // Twice the area of a half disc of radius 10, near enough for a sampled arc.
    expect(Math.abs(signedArea(outline)) / 2).toBeCloseTo((Math.PI * 100) / 2, 0);
  });

  it('keeps its end on the circle its start is on, whatever else moves', () => {
    const sketch = halfDisc();
    // Pull the end out to 14 from the centre; the arc must bring it back.
    sketch.points[2] = { u: -14, v: 0 };
    const result = solveSketch(sketch, new Map());
    expect(result.solved).toBe(true);
    const [c, a, b] = result.points;
    expect(Math.hypot(b!.u - c!.u, b!.v - c!.v)).toBeCloseTo(Math.hypot(a!.u - c!.u, a!.v - c!.v), 6);
    expect(result.radii[1]).toBeCloseTo(Math.hypot(a!.u - c!.u, a!.v - c!.v), 9);
  });

  it('is held to a radius dimension', () => {
    const sketch = halfDisc();
    sketch.constraints.push({ kind: 'radius', circle: 1, dimension: 'r' });
    const result = solveSketch(sketch, new Map([['r', 6]]));
    expect(result.solved).toBe(true);
    expect(result.radii[1]).toBeCloseTo(6, 6);
  });

  it('keeps its centre, renumbered, when a point before it is removed', () => {
    // Older than splines: removing points renumbered an arc's ends but not its
    // centre, and could remove the centre from under it.
    const sketch = halfDisc();
    sketch.points.unshift({ u: 99, v: 99 });
    sketch.entities = [
      { kind: 'line', a: 3, b: 2 },
      { kind: 'arc', centre: 1, a: 2, b: 3 },
    ];
    const draft = { sketch, dimensions: new Map<string, number>() };
    removeParts(draft, [], [0, 1]);
    expect(draft.sketch.points).toEqual([O, E, W]);
    expect(draft.sketch.entities[1]).toEqual({ kind: 'arc', centre: 0, a: 1, b: 2 });
  });
});
