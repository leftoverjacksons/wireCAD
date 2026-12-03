import { describe, expect, it } from 'vitest';
import { formOf } from '../geometry/forms.js';
import { kernelModel } from '../testing/model.js';

type Row = Array<string | number>;

/** A sketch of the given points and entities on XY, extruded 10 as asked. */
async function extruded(
  points: number[],
  entities: Row[],
  options: { operation?: string; constraints?: Row[]; dims?: Array<string | number> } = {},
) {
  const model = await kernelModel();
  model.graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points,
      entities,
      constraints: options.constraints ?? [],
      dims: options.dims ?? [],
      ...Object.fromEntries(
        (options.dims ?? []).flatMap((value, i, all) => (i % 2 === 0 ? [[`d_${value}`, all[i + 1]]] : [])),
      ),
    },
  });
  model.graph.addNode('solid.extrude', {
    id: 'ex',
    inputs: { distance: 10, operation: options.operation ?? 'New body' },
  });
  model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'ex', port: 'profile' });
  return model;
}

describe('arcs in a sketch, on the real kernel', () => {
  it('closes a half disc from a line and the arc over it', async () => {
    // Points: the centre, then the two ends. The arc runs anticlockwise from
    // (10, 0) to (-10, 0): over the top.
    const model = await extruded([0, 0, 10, 0, -10, 0], [
      ['line', 2, 1],
      ['arc', 0, 1, 2],
    ]);
    expect(model.error('sk')).toBeNull();
    expect(model.volume('ex')).toBeCloseTo(((Math.PI * 100) / 2) * 10, 4);
    expect(model.extent('ex').max.y).toBeCloseTo(10, 6);
  });

  it('takes the other half when the arc runs the other way', async () => {
    const model = await extruded([0, 0, 10, 0, -10, 0], [
      ['line', 1, 2],
      ['arc', 0, 2, 1],
    ]);
    expect(model.volume('ex')).toBeCloseTo(((Math.PI * 100) / 2) * 10, 4);
    expect(model.extent('ex').min.y).toBeCloseTo(-10, 6);
  });

  it('makes a slot of two lines and two arcs', async () => {
    // Straight sides 20 long, ends of radius 5.
    const model = await extruded(
      [0, 0, 0, -5, 20, -5, 20, 0, 20, 5, 0, 5],
      [
        ['line', 1, 2],
        ['arc', 3, 2, 4],
        ['line', 4, 5],
        ['arc', 0, 5, 1],
      ],
    );
    expect(model.volume('ex')).toBeCloseTo((2 * 5 * 20 + Math.PI * 25) * 10, 4);
  });

  it('holds an arc to the radius it is dimensioned to', async () => {
    const model = await extruded(
      [0, 0, 10, 0, -10, 0],
      [
        ['line', 2, 1],
        ['arc', 0, 1, 2],
      ],
      {
        constraints: [
          ['lockU', 0, 'cu'],
          ['lockV', 0, 'cv'],
          ['horizontal', 0],
          ['radius', 1, 'r'],
        ],
        dims: ['cu', 0, 'cv', 0, 'r', 6],
      },
    );
    expect(model.error('sk')).toBeNull();
    expect(model.volume('ex')).toBeCloseTo(((Math.PI * 36) / 2) * 10, 3);
  });

  it('cuts a hole with an arc in it out of what surrounds it', async () => {
    // A 40 x 30 plate, and inside it the half disc of radius 8 about (20, 10).
    const model = await extruded(
      [0, 0, 40, 0, 40, 30, 0, 30, 20, 10, 28, 10, 12, 10],
      [
        ['line', 0, 1],
        ['line', 1, 2],
        ['line', 2, 3],
        ['line', 3, 0],
        ['line', 6, 5],
        ['arc', 4, 5, 6],
      ],
    );
    expect(model.volume('ex')).toBeCloseTo((40 * 30 - (Math.PI * 64) / 2) * 10, 3);
  });

  it('sweeps an open arc as a surface as long as the arc', async () => {
    // A quarter circle of radius 10, not closed by anything.
    const model = await extruded([0, 0, 10, 0, 0, 10], [['arc', 0, 1, 2]], { operation: 'New surface' });
    expect(formOf(model.oc, model.shape('ex'))).toBe('sheet');
    expect(model.area('ex')).toBeCloseTo(((2 * Math.PI * 10) / 4) * 10, 4);
  });

  it('builds a slot drawn crooked exactly, once its joins are tangent', async () => {
    // Centres at (0, 0) and (20, 0), radius 5; the four ends drawn off by up
    // to a millimetre, as a hand would. The locks and radii fix the arcs, the
    // tangents swing the straight sides onto them.
    const model = await extruded(
      [0, 0, 0.4, 5.6, -0.3, -5.2, 20, 0, 19.2, -4.6, 20.5, 5.9],
      [
        ['arc', 0, 1, 2],
        ['line', 2, 4],
        ['arc', 3, 4, 5],
        ['line', 5, 1],
      ],
      {
        constraints: [
          ['lockU', 0, 'au'],
          ['lockV', 0, 'av'],
          ['lockU', 3, 'bu'],
          ['lockV', 3, 'bv'],
          ['radius', 0, 'ra'],
          ['radius', 2, 'rb'],
          ['tangent', 0, 1],
          ['tangent', 1, 2],
          ['tangent', 2, 3],
          ['tangent', 3, 0],
        ],
        dims: ['au', 0, 'av', 0, 'bu', 20, 'bv', 0, 'ra', 5, 'rb', 5],
      },
    );
    expect(model.error('sk')).toBeNull();
    expect(model.volume('ex')).toBeCloseTo((2 * 5 * 20 + Math.PI * 25) * 10, 3);
  });
});
