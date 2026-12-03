import { describe, expect, it } from 'vitest';
import { endHolds, polesOf, splineSamples } from './spline.js';

const near = (a: { u: number; v: number }, b: { u: number; v: number }) => Math.hypot(a.u - b.u, a.v - b.v);

describe('a spline through clicked points', () => {
  const through = [
    { u: 0, v: 0 },
    { u: 10, v: 8 },
    { u: 20, v: 0 },
    { u: 30, v: 6 },
  ];

  it('passes through every point, and starts and ends exactly on the first and last', () => {
    const poles = polesOf(through, false);
    expect(poles).toHaveLength(3 * 3 + 1);
    for (const [i, p] of through.entries()) expect(poles[3 * i]).toEqual(p);
    const samples = splineSamples(through, false);
    expect(samples[0]).toEqual(through[0]);
    expect(samples.at(-1)).toEqual(through.at(-1));
  });

  it('turns smoothly through each point: the poles either side are in line with it', () => {
    const poles = polesOf(through, false);
    for (let k = 3; k + 3 < poles.length; k += 3) {
      const before = poles[k - 1]!;
      const at = poles[k]!;
      const after = poles[k + 1]!;
      const cross = (at.u - before.u) * (after.v - at.v) - (at.v - before.v) * (after.u - at.u);
      expect(cross).toBeCloseTo(0, 9);
    }
  });

  it('through points on a line is that line', () => {
    const straight = splineSamples(
      [
        { u: 0, v: 0 },
        { u: 5, v: 0 },
        { u: 20, v: 0 },
      ],
      false,
    );
    for (const p of straight) expect(p.v).toBeCloseTo(0, 12);
  });

  it('closed, comes back round to where it started and is smooth there too', () => {
    const square = [
      { u: 10, v: 0 },
      { u: 0, v: 10 },
      { u: -10, v: 0 },
      { u: 0, v: -10 },
    ];
    const poles = polesOf(square, true);
    expect(poles).toHaveLength(4 * 3 + 1);
    expect(poles.at(-1)).toEqual(poles[0]);
    const first = poles[1]!;
    const last = poles.at(-2)!;
    const start = poles[0]!;
    const cross = (start.u - last.u) * (first.v - start.v) - (start.v - last.v) * (first.u - start.u);
    expect(cross).toBeCloseTo(0, 9);
    // Through four points of a circle of radius 10 it rounds them off inside
    // the circle: each handle is a sixth of the gap between the neighbours,
    // 3.3 long where a true quarter circle needs 5.5, so halfway round it is at
    // (6.25, 6.25), not on the circle. Four points do not make a circle.
    expect(poles[1]!.v).toBeCloseTo(10 / 3, 9);
    const samples = splineSamples(square, true);
    expect(samples[8]!.u).toBeCloseTo(6.25, 9);
    expect(samples[8]!.v).toBeCloseTo(6.25, 9);
    for (const p of samples) expect(Math.hypot(p.u, p.v)).toBeLessThan(10 + 1e-9);
  });

  it('does not loop or overshoot where two points crowd together', () => {
    const crowded = [
      { u: 0, v: 0 },
      { u: 10, v: 0 },
      { u: 10.2, v: 0.2 },
      { u: 20, v: 0 },
    ];
    for (const p of splineSamples(crowded, false)) {
      expect(p.u).toBeGreaterThan(-0.5);
      expect(p.u).toBeLessThan(20.5);
      expect(Math.abs(p.v)).toBeLessThan(2);
    }
    expect(near(splineSamples(crowded, false).at(-1)!, crowded[3]!)).toBe(0);
  });
});

import { removeParts } from './draw.js';
import { decodeSketch, encodeSketch, type Sketch } from './model.js';
import { regionsOf, chainsOf } from './regions.js';

describe('a spline in a sketch', () => {
  const closed = (): Sketch => ({
    points: [
      { u: 10, v: 0 },
      { u: 0, v: 10 },
      { u: -10, v: 0 },
      { u: 0, v: -10 },
    ],
    entities: [{ kind: 'spline', a: 0, b: 0, through: [1, 2, 3] }],
    constraints: [],
  });

  it('survives being written and read back', () => {
    const { points, entities, constraints } = encodeSketch(closed());
    expect(entities).toEqual([['spline', 0, 0, 1, 2, 3]]);
    expect(decodeSketch(points, entities, constraints)).toEqual(closed());
  });

  it('closed, is an outline on its own', () => {
    expect(regionsOf(closed())).toEqual([{ kind: 'loop', entities: [0], points: [0] }]);
  });

  it('open, joins a line at its ends into an outline, or alone is a curve', () => {
    const open: Sketch = {
      points: [
        { u: 0, v: 0 },
        { u: 30, v: 0 },
        { u: 20, v: 12 },
        { u: 8, v: 9 },
      ],
      entities: [{ kind: 'spline', a: 1, b: 0, through: [2, 3] }],
      constraints: [],
    };
    expect(chainsOf(open)).toHaveLength(1);
    open.entities.push({ kind: 'line', a: 0, b: 1 });
    expect(regionsOf(open)).toHaveLength(1);
  });

  it('keeps every point it passes through, renumbered, when something before them goes', () => {
    const sketch = closed();
    sketch.points.unshift({ u: 50, v: 50 });
    sketch.entities = [{ kind: 'spline', a: 1, b: 1, through: [2, 3, 4] }];
    const draft = { sketch, dimensions: new Map<string, number>() };
    // Asked to remove its points too: they are still needed, so they stay.
    removeParts(draft, [], [0, 2, 3]);
    expect(draft.sketch.points).toHaveLength(4);
    expect(draft.sketch.entities).toEqual([{ kind: 'spline', a: 0, b: 0, through: [1, 2, 3] }]);
  });
});

describe('a spline end held tangent', () => {
  const through = [
    { u: 10, v: 0 },
    { u: 20, v: 8 },
    { u: 30, v: 0 },
  ];
  const along = (from: { u: number; v: number }, to: { u: number; v: number }) => {
    const length = Math.hypot(to.u - from.u, to.v - from.v);
    return { u: (to.u - from.u) / length, v: (to.v - from.v) / length, length };
  };

  it('leaves its start along the direction it is held to, a third of the way to the next point at weight 1', () => {
    const poles = polesOf(through, false, { start: { away: { u: 1, v: 0 }, weight: 1 } });
    const handle = along(poles[0]!, poles[1]!);
    expect(handle.u).toBeCloseTo(1, 12);
    expect(handle.v).toBeCloseTo(0, 12);
    expect(handle.length).toBeCloseTo(Math.hypot(10, 8) / 3, 12);
  });

  it('reaches further the heavier it is, and moves no pole but the one beside the end', () => {
    const free = polesOf(through, false);
    const light = polesOf(through, false, { end: { away: { u: 0, v: -1 }, weight: 1 } });
    const heavy = polesOf(through, false, { end: { away: { u: 0, v: -1 }, weight: 3 } });
    const last = free.length - 1;
    expect(near(heavy[last - 1]!, heavy[last]!)).toBeCloseTo(3 * near(light[last - 1]!, light[last]!), 12);
    for (const poles of [light, heavy]) {
      for (const [i, pole] of poles.entries()) if (i !== last - 1) expect(pole).toEqual(free[i]);
    }
    // Arriving at its end it runs against `away`, which is the way the line
    // it is held to goes on from there.
    expect(heavy[last - 1]!.v).toBeLessThan(heavy[last]!.v);
  });

  it('ignores a weight of zero or less rather than folding the end back', () => {
    expect(polesOf(through, false, { start: { away: { u: 1, v: 0 }, weight: 0 } })).toEqual(polesOf(through, false));
  });
});

describe('which way a held end goes', () => {
  // Points: a line from (0,0) to (10,0); a spline from (10,0) through (20,8) to (30,0);
  // an arc about (30,10) from (30,0) anticlockwise round to (40,10).
  const points = [
    { u: 0, v: 0 },
    { u: 10, v: 0 },
    { u: 20, v: 8 },
    { u: 30, v: 0 },
    { u: 30, v: 10 },
    { u: 40, v: 10 },
  ];
  const sketch = (constraints: Sketch['constraints']): Sketch => ({
    points,
    entities: [
      { kind: 'line', a: 0, b: 1 },
      { kind: 'spline', a: 1, b: 3, through: [2] },
      { kind: 'arc', centre: 4, a: 3, b: 5 },
    ],
    constraints,
  });

  it('goes straight on past the end of a line', () => {
    const ends = endHolds(sketch([{ kind: 'splineTangent', a: 1, b: 0, point: 1, dimension: 'weight1' }]), 1, points, new Map([['weight1', 2]]));
    expect(ends.start).toEqual({ away: { u: 1, v: 0 }, weight: 2 });
    expect(ends.end).toBeUndefined();
  });

  it('goes back the way an arc came, past the start it shares', () => {
    // The arc leaves (30,0) heading +u, anticlockwise about (30,10); the spline
    // arriving there carries on into it, so `away` from the arc points -u.
    const ends = endHolds(sketch([{ kind: 'splineTangent', a: 1, b: 2, point: 3, dimension: 'weight1' }]), 1, points, new Map([['weight1', 1]]));
    expect(ends.end?.away.u).toBeCloseTo(-1, 12);
    expect(ends.end?.away.v).toBeCloseTo(0, 12);
  });

  it('holds nothing for a rule whose two no longer share an end', () => {
    const apart = sketch([{ kind: 'splineTangent', a: 1, b: 0, point: 1, dimension: 'weight1' }]);
    apart.entities[0] = { kind: 'line', a: 0, b: 4 };
    expect(endHolds(apart, 1, points, new Map([['weight1', 1]]))).toEqual({});
  });
});

describe('a held end, stored', () => {
  it('keeps which end it holds and the name of its weight through saving and opening', () => {
    const sketch: Sketch = {
      points: [
        { u: 0, v: 0 },
        { u: 30, v: 0 },
        { u: 20, v: 12 },
      ],
      entities: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'spline', a: 1, b: 0, through: [2] },
      ],
      constraints: [
        { kind: 'splineTangent', a: 1, b: 0, point: 1, dimension: 'weight1' },
        { kind: 'splineTangent', a: 1, b: 0, point: 0, dimension: 'weight2' },
      ],
    };
    const { points, entities, constraints } = encodeSketch(sketch);
    expect(decodeSketch(points, entities, constraints)).toEqual(sketch);
  });
});
