import { describe, expect, it } from 'vitest';
import { formOf } from '../geometry/forms.js';
import { kernelModel } from '../testing/model.js';

type Row = Array<string | number>;

/** Four lines round the rectangle from (u0, v0) to (u1, v1), its points starting at `at`. */
function rectangle(u0: number, v0: number, u1: number, v1: number, at = 0) {
  return {
    points: [u0, v0, u1, v0, u1, v1, u0, v1],
    entities: [
      ['line', at, at + 1],
      ['line', at + 1, at + 2],
      ['line', at + 2, at + 3],
      ['line', at + 3, at],
    ] as Row[],
  };
}

/** A sketch on XY of the given points and entities, revolved as asked. */
async function revolved(
  points: number[],
  entities: Row[],
  inputs: { axis?: string; angle?: number; operation?: string } = {},
) {
  const model = await kernelModel();
  model.graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: { points, entities, constraints: [], dims: [] },
  });
  model.graph.addNode('solid.revolve', {
    id: 'rev',
    inputs: { axis: 'Line in sketch', angle: 360, operation: 'New body', ...inputs },
  });
  model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'rev', port: 'profile' });
  return model;
}

/** A ring: the rectangle x 5…15, y 0…20, beside a line drawn up the Y axis. */
function ringSketch() {
  const outline = rectangle(5, 0, 15, 20);
  return {
    points: [...outline.points, 0, -5, 0, 30],
    entities: [...outline.entities, ['line', 4, 5]] as Row[],
  };
}

const RING_VOLUME = Math.PI * (15 ** 2 - 5 ** 2) * 20;

describe('Revolve, on the real kernel', () => {
  it('turns a rectangle about a line drawn in its sketch into a ring', async () => {
    const { points, entities } = ringSketch();
    const model = await revolved(points, entities);
    expect(model.error('rev')).toBeNull();
    expect(model.volume('rev')).toBeCloseTo(RING_VOLUME, 4);
    const { min, max } = model.extent('rev');
    expect(min.x).toBeCloseTo(-15, 4);
    expect(max.x).toBeCloseTo(15, 4);
    expect(min.z).toBeCloseTo(-15, 4);
    expect(max.z).toBeCloseTo(15, 4);
    expect(min.y).toBeCloseTo(0, 4);
    expect(max.y).toBeCloseTo(20, 4);
  });

  it('makes a cylinder of a half-section drawn against a world axis', async () => {
    const { points, entities } = rectangle(0, 0, 10, 20);
    const model = await revolved(points, entities, { axis: 'Y axis' });
    expect(model.error('rev')).toBeNull();
    expect(model.volume('rev')).toBeCloseTo(Math.PI * 100 * 20, 4);
  });

  it('makes a torus of a circle', async () => {
    const model = await revolved([10, 0], [['circle', 0, 3]], { axis: 'Y axis' });
    expect(model.error('rev')).toBeNull();
    expect(model.volume('rev')).toBeCloseTo(2 * Math.PI ** 2 * 10 * 9, 2);
  });

  it('turns only part of the way round, and the other way for a negative angle', async () => {
    const { points, entities } = ringSketch();
    const forward = await revolved(points, entities, { angle: 90 });
    expect(forward.volume('rev')).toBeCloseTo(RING_VOLUME / 4, 4);
    const back = await revolved(points, entities, { angle: -90 });
    expect(back.volume('rev')).toBeCloseTo(RING_VOLUME / 4, 4);
    // A quarter turn about +Y carries +X towards −Z; the other way, towards +Z.
    expect(forward.extent('rev').min.z).toBeCloseTo(-15, 4);
    expect(forward.extent('rev').max.z).toBeCloseTo(0, 4);
    expect(back.extent('rev').max.z).toBeCloseTo(15, 4);
    expect(back.extent('rev').min.z).toBeCloseTo(0, 4);
  });

  it('refuses a profile on both sides of its axis, which would pass through itself', async () => {
    const { points, entities } = rectangle(-5, 0, 5, 20);
    const model = await revolved(points, entities, { axis: 'Y axis' });
    expect(model.error('rev')).toMatch(/crosses the Y axis/);
  });

  it('refuses a circle crossing its axis, though no corner of it does', async () => {
    const model = await revolved([2, 0], [['circle', 0, 5]], { axis: 'Y axis' });
    expect(model.error('rev')).toMatch(/crosses/);
  });

  it('refuses an axis that does not lie along the sketch’s plane', async () => {
    const { points, entities } = rectangle(5, 0, 15, 20);
    const model = await revolved(points, entities, { axis: 'Z axis' });
    expect(model.error('rev')).toMatch(/does not lie along the sketch’s plane|does not lie along the sketch's plane/);
  });

  it('asks for a line when the sketch has none to turn about', async () => {
    const { points, entities } = rectangle(5, 0, 15, 20);
    const model = await revolved(points, entities);
    expect(model.error('rev')).toMatch(/Draw a straight line/);
  });

  it('will not guess between two lines that could each be the axis', async () => {
    const { points, entities } = ringSketch();
    const model = await revolved(
      [...points, -5, 0, -5, 10],
      [...entities, ['line', 6, 7]],
    );
    expect(model.error('rev')).toMatch(/2 straight lines/);
  });

  it('turns an open line into a surface, a tube with its ends open', async () => {
    const model = await revolved([5, 0, 5, 20], [['line', 0, 1]], {
      axis: 'Y axis',
      operation: 'New surface',
    });
    expect(model.error('rev')).toBeNull();
    expect(formOf(model.oc, model.shape('rev'))).toBe('sheet');
    expect(model.area('rev')).toBeCloseTo(2 * Math.PI * 5 * 20, 4);
  });

  it('does not revolve the axis line itself into a surface', async () => {
    // An arc beside the axis: only the arc sweeps, into a band of a sphere.
    const model = await revolved(
      [0, 0, 10, 0, 0, 10, 0, -20, 0, 20],
      [
        ['arc', 0, 1, 2],
        ['line', 3, 4],
      ],
      { operation: 'New surface' },
    );
    expect(model.error('rev')).toBeNull();
    // A quarter circle of radius 10 about the axis through its centre: a hemisphere.
    expect(model.area('rev')).toBeCloseTo(2 * Math.PI * 100, 2);
  });

  it('cuts what it makes from a target body', async () => {
    const model = await kernelModel();
    const { graph } = model;
    // A block x −10…10, y 5…15, z 0…10; a cylinder of radius 5 along Y
    // through it, centred on z = 0, so half of it is in the block.
    graph.addNode('sketch.rectangle', { id: 'blockSketch', inputs: { width: 20, height: 10, u: -10, v: 5 } });
    graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 10 } });
    graph.connect({ node: 'blockSketch', port: 'profile' }, { node: 'block', port: 'profile' });
    graph.addNode('sketch.rectangle', { id: 'section', inputs: { width: 5, height: 30, u: 0, v: 0 } });
    graph.addNode('solid.revolve', { id: 'rev', inputs: { axis: 'Y axis', angle: 360, operation: 'Cut' } });
    graph.connect({ node: 'section', port: 'profile' }, { node: 'rev', port: 'profile' });
    graph.connect({ node: 'block', port: 'solid' }, { node: 'rev', port: 'target' });
    expect(model.error('rev')).toBeNull();
    expect(model.volume('rev')).toBeCloseTo(20 * 10 * 10 - (Math.PI * 25 * 10) / 2, 4);
  });
});
