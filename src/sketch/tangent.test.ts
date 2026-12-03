import { describe, expect, it } from 'vitest';
import { touchOf } from './glyphs.js';
import { decodeSketch, encodeSketch, type Sketch } from './model.js';
import { solveSketch } from './solver.js';

type P = { u: number; v: number };
const dot = (a: P, b: P) => a.u * b.u + a.v * b.v;
const cross = (a: P, b: P) => a.u * b.v - a.v * b.u;
const minus = (a: P, b: P) => ({ u: a.u - b.u, v: a.v - b.v });

describe('a tangent where a line and an arc share an end', () => {
  // A quarter arc about the origin from (10, 0) to (0, 10), and a line leaving
  // its start at a slant that is not square to the radius there.
  const sketch = (): Sketch => ({
    points: [
      { u: 0, v: 0 },
      { u: 10, v: 0 },
      { u: 0, v: 10 },
      { u: 13, v: -9 },
    ],
    entities: [
      { kind: 'arc', centre: 0, a: 1, b: 2 },
      { kind: 'line', a: 1, b: 3 },
    ],
    constraints: [{ kind: 'tangent', a: 1, b: 0 }],
  });

  it('turns the line square to the radius at the end they share', () => {
    const result = solveSketch(sketch(), new Map());
    expect(result.solved).toBe(true);
    const [c, end, , far] = result.points as P[];
    const along = minus(far!, end!);
    const radial = minus(end!, c!);
    expect(dot(along, radial) / Math.hypot(along.u, along.v) / Math.hypot(radial.u, radial.v)).toBeCloseTo(0, 6);
  });

  it('survives being written and read back', () => {
    const { points, entities, constraints } = encodeSketch(sketch());
    expect(decodeSketch(points, entities, constraints)).toEqual(sketch());
  });

  it('is marked where the two meet', () => {
    const at = touchOf(sketch(), sketch().points, 1, 0);
    expect(at).toEqual({ u: 10, v: 0 });
  });
});

describe('a tangent between things that share no end', () => {
  it('keeps a line a radius from a circle', () => {
    const sketch: Sketch = {
      points: [
        { u: 0, v: 0 },
        { u: -10, v: 8 },
        { u: 10, v: 8.5 },
      ],
      entities: [
        { kind: 'circle', centre: 0, radius: 5 },
        { kind: 'line', a: 1, b: 2 },
      ],
      constraints: [{ kind: 'tangent', a: 0, b: 1 }],
    };
    const result = solveSketch(sketch, new Map());
    expect(result.solved).toBe(true);
    const [c, p, q] = result.points as P[];
    const d = minus(q!, p!);
    const off = Math.abs(cross(d, minus(c!, p!))) / Math.hypot(d.u, d.v);
    expect(off).toBeCloseTo(result.radii[0]!, 6);
    // The foot of the centre on the line is where it is marked.
    const touch = touchOf(sketch, result.points, 0, 1)!;
    expect(Math.hypot(touch.u - c!.u, touch.v - c!.v)).toBeCloseTo(off, 6);
  });

  it('keeps two circles drawn apart touching from outside', () => {
    const sketch: Sketch = {
      points: [
        { u: 0, v: 0 },
        { u: 10, v: 0 },
      ],
      entities: [
        { kind: 'circle', centre: 0, radius: 3 },
        { kind: 'circle', centre: 1, radius: 4 },
      ],
      constraints: [{ kind: 'tangent', a: 0, b: 1 }],
    };
    const result = solveSketch(sketch, new Map());
    expect(result.solved).toBe(true);
    const [c1, c2] = result.points as P[];
    expect(Math.hypot(c2!.u - c1!.u, c2!.v - c1!.v)).toBeCloseTo(result.radii[0]! + result.radii[1]!, 6);
  });

  it('keeps a circle drawn inside another touching from inside', () => {
    const sketch: Sketch = {
      points: [
        { u: 0, v: 0 },
        { u: 3, v: 0 },
      ],
      entities: [
        { kind: 'circle', centre: 0, radius: 10 },
        { kind: 'circle', centre: 1, radius: 4 },
      ],
      constraints: [{ kind: 'tangent', a: 0, b: 1 }],
    };
    const result = solveSketch(sketch, new Map());
    expect(result.solved).toBe(true);
    const [c1, c2] = result.points as P[];
    expect(Math.hypot(c2!.u - c1!.u, c2!.v - c1!.v)).toBeCloseTo(
      Math.abs(result.radii[0]! - result.radii[1]!),
      6,
    );
    // Marked on the big circle's rim, on the small one's side.
    const touch = touchOf(sketch, result.points, 0, 1, result.radii)!;
    expect(Math.hypot(touch.u - c1!.u, touch.v - c1!.v)).toBeCloseTo(result.radii[0]!, 6);
    expect(touch.u).toBeGreaterThan(0);
  });

  it('runs two arcs that share an end on through it, centres in line', () => {
    // An S: two half circles meeting at the origin, the second's centre off line.
    const sketch: Sketch = {
      points: [
        { u: -5, v: 0 },
        { u: -10, v: 0 },
        { u: 0, v: 0 },
        { u: 5, v: 1.5 },
        { u: 10, v: 0 },
      ],
      entities: [
        { kind: 'arc', centre: 0, a: 2, b: 1 },
        { kind: 'arc', centre: 3, a: 2, b: 4 },
      ],
      constraints: [{ kind: 'tangent', a: 0, b: 1 }],
    };
    const result = solveSketch(sketch, new Map());
    expect(result.solved).toBe(true);
    const [c1, , joint, c2] = result.points as P[];
    const r1 = minus(joint!, c1!);
    const r2 = minus(joint!, c2!);
    expect(cross(r1, r2) / Math.hypot(r1.u, r1.v) / Math.hypot(r2.u, r2.v)).toBeCloseTo(0, 6);
  });

  it('is refused between two lines', () => {
    const sketch: Sketch = {
      points: [
        { u: 0, v: 0 },
        { u: 10, v: 0 },
        { u: 0, v: 5 },
      ],
      entities: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'line', a: 0, b: 2 },
      ],
      constraints: [{ kind: 'tangent', a: 0, b: 1 }],
    };
    expect(() => solveSketch(sketch, new Map())).toThrow(/not two lines/);
  });
});
