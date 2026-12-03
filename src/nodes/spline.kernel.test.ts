import { describe, expect, it } from 'vitest';
import { formOf } from '../geometry/forms.js';
import { signedArea } from '../sketch/regions.js';
import { decodeSketch } from '../sketch/model.js';
import { endHolds, splineSamples } from '../sketch/spline.js';
import { kernelModel } from '../testing/model.js';

type Row = Array<string | number>;
type P = { u: number; v: number };

async function extruded(
  points: number[],
  entities: Row[],
  operation = 'New body',
  constraints: Row[] = [],
  dims: Row = [],
) {
  const model = await kernelModel();
  model.graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: { points, entities, constraints, dims },
  });
  model.graph.addNode('solid.extrude', { id: 'ex', inputs: { distance: 10, operation } });
  model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'ex', port: 'profile' });
  return model;
}

const pairs = (flat: number[]): P[] =>
  Array.from({ length: flat.length / 2 }, (_, i) => ({ u: flat[2 * i]!, v: flat[2 * i + 1]! }));

/** The area inside a curve, from the same samples the sketch draws, taken very fine. */
const areaOf = (outline: P[]) => Math.abs(signedArea(outline)) / 2;

/** Within one part in two thousand: what a fine mesh of the true body reads. */
const near = (measured: number, wanted: number) => expect(Math.abs(measured - wanted) / wanted).toBeLessThan(5e-4);

describe('splines in a sketch, on the real kernel', () => {
  it('builds a closed spline as exactly the curve the sketch draws', async () => {
    const flat = [10, 0, 0, 10, -10, 0, 0, -10];
    const model = await extruded(flat, [['spline', 0, 0, 1, 2, 3]]);
    expect(model.error('sk')).toBeNull();
    const area = areaOf(splineSamples(pairs(flat), true, {}, 2000));
    near(model.meshVolume('ex'), area * 10);
    // It passes through its points: out to 10 at the first and no further.
    expect(model.extent('ex').max.x).toBeCloseTo(10, 6);
  });

  it('is closed by a line drawn between its ends', async () => {
    // The line along the bottom, then the spline back over the top through two points.
    const flat = [0, 0, 30, 0, 20, 12, 8, 9];
    const model = await extruded(flat, [
      ['line', 0, 1],
      ['spline', 1, 0, 2, 3],
    ]);
    expect(model.error('sk')).toBeNull();
    const curve = splineSamples(pairs([30, 0, 20, 12, 8, 9, 0, 0]), false, {}, 2000);
    near(model.meshVolume('ex'), areaOf(curve) * 10);
  });

  it('cuts a hole shaped as a spline out of what surrounds it', async () => {
    const flat = [-20, -20, 20, -20, 20, 20, -20, 20, 10, 0, 0, 10, -10, 0, 0, -10];
    const model = await extruded(flat, [
      ['line', 0, 1],
      ['line', 1, 2],
      ['line', 2, 3],
      ['line', 3, 0],
      ['spline', 4, 4, 5, 6, 7],
    ]);
    const hole = areaOf(splineSamples(pairs(flat.slice(8)), true, {}, 2000));
    near(model.meshVolume('ex'), (40 * 40 - hole) * 10);
  });

  it('sweeps an open spline as one smooth sheet', async () => {
    const flat = [0, 0, 10, 8, 20, 0, 30, 6];
    const model = await extruded(flat, [['spline', 0, 3, 1, 2]], 'New surface');
    expect(formOf(model.oc, model.shape('ex'))).toBe('sheet');
    const curve = splineSamples(pairs(flat), false, {}, 2000);
    let length = 0;
    for (let i = 1; i < curve.length; i++) {
      length += Math.hypot(curve[i]!.u - curve[i - 1]!.u, curve[i]!.v - curve[i - 1]!.v);
    }
    near(model.area('ex'), length * 10);
    // One edge along the curve, so the sheet has four edges, the curve at top
    // and bottom and a straight side at each end. A Bézier edge per span would
    // make three faces with seams between them, and ten edges.
    expect(model.edges('ex')).toHaveLength(4);
  });

  it('can be shelled, which needs its sides smooth where the spans meet', async () => {
    const model = await extruded([10, 0, 0, 10, -10, 0, 0, -10], [['spline', 0, 0, 1, 2, 3]]);
    model.graph.addNode('solid.shell', { id: 'shell', inputs: { thickness: 1, nx: 0, ny: 0, nz: 1, rank: 0 } });
    model.graph.connect({ node: 'ex', port: 'solid' }, { node: 'shell', port: 'solid' });
    expect(model.error('shell')).toBeNull();
    const oc = model.oc as unknown as { BRepCheck_Analyzer: new (s: unknown, g: boolean) => { IsValid_2(): boolean } };
    expect(new oc.BRepCheck_Analyzer(model.shape('shell'), true).IsValid_2()).toBe(true);
    // Walls one thick round a perimeter of 59.45, ten high, and a floor: well
    // under the solid it came from, and well over the walls alone.
    const shell = model.meshVolume('shell');
    expect(shell).toBeGreaterThan(59.45 * 1 * 9 * 0.9);
    expect(shell).toBeLessThan(2733 * 0.5);
  });

  it('builds a spline held tangent at both ends exactly as the sketch draws it', async () => {
    // The line along the bottom, and the spline back over the top, each end
    // held to the line: it leaves (30,0) heading on to the right and comes
    // back into (0,0) from the left, so it swells out past both ends.
    const flat = [0, 0, 30, 0, 20, 12, 8, 9];
    const entities: Row[] = [
      ['line', 0, 1],
      ['spline', 1, 0, 2, 3],
    ];
    const constraints: Row[] = [
      ['splineTangent', 1, 0, 1, 'weight1'],
      ['splineTangent', 1, 0, 0, 'weight2'],
    ];
    const model = await extruded(flat, entities, 'New body', constraints, ['weight1', 2, 'weight2', 1]);
    expect(model.error('sk')).toBeNull();

    // Held the way the sketch holds it, the area matches; free, it would not.
    const sketch = decodeSketch(flat, entities, constraints);
    const ends = endHolds(sketch, 1, pairs(flat), new Map([['weight1', 2], ['weight2', 1]]));
    const knots = pairs([30, 0, 20, 12, 8, 9, 0, 0]);
    const held = areaOf(splineSamples(knots, false, ends, 2000));
    const free = areaOf(splineSamples(knots, false, {}, 2000));
    near(model.meshVolume('ex'), held * 10);
    expect(ends.start?.weight).toBe(2);
    expect(ends.end?.away).toEqual({ u: -1, v: 0 });
    expect(Math.abs(held - free) / free).toBeGreaterThan(0.01);
  });

  it('refuses a weight of zero, saying what the weight is for', async () => {
    const model = await extruded(
      [0, 0, 30, 0, 20, 12, 8, 9],
      [
        ['line', 0, 1],
        ['spline', 1, 0, 2, 3],
      ],
      'New body',
      [['splineTangent', 1, 0, 1, 'weight1']],
      ['weight1', 0],
    );
    expect(model.error('sk')).toMatch(/Weight "weight1" must be more than 0/);
  });
});
