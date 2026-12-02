import { describe, expect, it } from 'vitest';
import { formOf } from '../geometry/forms.js';
import { kernelModel } from '../testing/model.js';

/** Points as a sketch stores them: U and V, flat. */
const RECTANGLE = { points: [0, 0, 50, 0, 50, 30, 0, 30], lines: [[0, 1], [1, 2], [2, 3], [3, 0]] };
/** An L that stops short: 40 along, then 20 up, never closing. */
const OPEN_L = { points: [0, 0, 40, 0, 40, 20], lines: [[0, 1], [1, 2]] };

/** A sketch of the given lines on XY, extruded 10 with the given operation. */
async function extruded(
  drawing: { points: number[]; lines: number[][] },
  operation: string,
  extra?: { points: number[]; lines: number[][] },
) {
  const model = await kernelModel();
  const points = [...drawing.points, ...(extra?.points ?? [])];
  const offset = drawing.points.length / 2;
  const lines = [
    ...drawing.lines,
    ...(extra?.lines ?? []).map(([a, b]) => [a! + offset, b! + offset]),
  ];
  model.graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points,
      entities: lines.map(([a, b]) => ['line', a ?? 0, b ?? 0]),
      constraints: [],
      dims: [],
    },
  });
  model.graph.addNode('solid.extrude', { id: 'ex', inputs: { distance: 10, operation } });
  model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'ex', port: 'profile' });
  return model;
}

describe('a sketch that does not close', () => {
  it('is a curve, not an error', async () => {
    const model = await extruded(OPEN_L, 'New surface');
    expect(model.error('sk')).toBeNull();
  });

  it('extrudes as a surface into a sheet as long as the curve and as tall as the distance', async () => {
    const model = await extruded(OPEN_L, 'New surface');
    expect(formOf(model.oc, model.shape('ex'))).toBe('sheet');
    expect(model.area('ex')).toBeCloseTo((40 + 20) * 10, 6);
    const { min, max } = model.extent('ex');
    expect(min.z).toBeCloseTo(0, 9);
    expect(max.z).toBeCloseTo(10, 9);
  });

  it('makes no solid, and says how to make a surface of it instead', async () => {
    const model = await extruded(OPEN_L, 'New body');
    expect(model.error('ex')).toMatch(/closes no outline.*New surface/);
  });
});

describe('extruding as a surface', () => {
  it('makes a closed outline a tube with its ends open', async () => {
    const model = await extruded(RECTANGLE, 'New surface');
    expect(formOf(model.oc, model.shape('ex'))).toBe('sheet');
    // The four walls and nothing across the ends.
    expect(model.area('ex')).toBeCloseTo(2 * (50 + 30) * 10, 6);
  });

  it('sweeps every curve in the sketch, closed and open', async () => {
    const model = await extruded(RECTANGLE, 'New surface', {
      points: [70, 0, 70, 25],
      lines: [[0, 1]],
    });
    expect(model.area('ex')).toBeCloseTo(2 * (50 + 30) * 10 + 25 * 10, 6);
  });
});

describe('a solid from a sketch that also holds a curve', () => {
  it('is filled from the outline alone, with no sheet grown off the line', async () => {
    const model = await extruded(RECTANGLE, 'New body', { points: [70, 0, 70, 25], lines: [[0, 1]] });
    expect(formOf(model.oc, model.shape('ex'))).toBe('solid');
    expect(model.volume('ex')).toBeCloseTo(50 * 30 * 10, 6);
    // Its surface is the closed box's alone: a sheet off the line would add 250.
    expect(model.area('ex')).toBeCloseTo(2 * (50 * 30 + 50 * 10 + 30 * 10), 6);
  });
});

describe('what only a solid can have done to it', () => {
  it('refuses to join onto a surface', async () => {
    const model = await extruded(OPEN_L, 'New surface');
    model.graph.addNode('sketch.rectangle', { id: 'r', inputs: { width: 10, height: 10 } });
    model.graph.addNode('solid.extrude', { id: 'boss', inputs: { distance: 5, operation: 'Join' } });
    model.graph.connect({ node: 'r', port: 'profile' }, { node: 'boss', port: 'profile' });
    model.graph.connect({ node: 'ex', port: 'solid' }, { node: 'boss', port: 'target' });
    expect(model.error('boss')).toMatch(/works on solids, and this is a surface/);
  });

  it('refuses to fillet a surface', async () => {
    const model = await extruded(OPEN_L, 'New surface');
    model.graph.addNode('solid.fillet', { id: 'f', inputs: { radius: 1 } });
    model.graph.connect({ node: 'ex', port: 'solid' }, { node: 'f', port: 'solid' });
    expect(model.error('f')).toMatch(/Fillet works on solids/);
  });

  it('refuses to split a surface, which is trimmed rather than split', async () => {
    const model = await extruded(OPEN_L, 'New surface');
    model.graph.addNode('plane.xy', { id: 'xy' });
    model.graph.addNode('plane.offset', { id: 'cut', inputs: { distance: 5 } });
    model.graph.addNode('solid.split', { id: 'split' });
    model.graph.connect({ node: 'xy', port: 'plane' }, { node: 'cut', port: 'plane' });
    model.graph.connect({ node: 'ex', port: 'solid' }, { node: 'split', port: 'solid' });
    model.graph.connect({ node: 'cut', port: 'plane' }, { node: 'split', port: 'plane' });
    expect(model.error('split')).toMatch(/Split Body works on solids/);
  });

  it('still moves a surface, which a move does to anything', async () => {
    const model = await extruded(OPEN_L, 'New surface');
    model.graph.addNode('solid.move', { id: 'm', inputs: { dz: 7 } });
    model.graph.connect({ node: 'ex', port: 'solid' }, { node: 'm', port: 'solid' });
    expect(formOf(model.oc, model.shape('m'))).toBe('sheet');
    expect(model.extent('m').min.z).toBeCloseTo(7, 9);
  });
});

/** A 60 × 40 × 20 block on XY, and its top face copied off as a surface. */
async function topFaceOfBlock() {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  // The top face: in the middle of the box across, at its very top, 60 × 40.
  graph.addNode('surface.copyface', { id: 'top', inputs: { fx: 0.5, fy: 0.5, fz: 1, area: 2400 } });
  graph.connect({ node: 'block', port: 'solid' }, { node: 'top', port: 'solid' });
  return model;
}

describe('copying a face off a body', () => {
  it('makes a sheet of that face, where the face is', async () => {
    const model = await topFaceOfBlock();
    expect(formOf(model.oc, model.shape('top'))).toBe('sheet');
    expect(model.area('top')).toBeCloseTo(2400, 6);
    const { min, max } = model.extent('top');
    expect(min.z).toBeCloseTo(20, 9);
    expect(max.z).toBeCloseTo(20, 9);
  });

  it('leaves the body it was copied from whole', async () => {
    const model = await topFaceOfBlock();
    expect(model.volume('block')).toBeCloseTo(48000, 6);
  });

  it('says so when nothing on the body answers to the face it names', async () => {
    const model = await topFaceOfBlock();
    // Far outside the block's box: no face is anywhere near it.
    model.graph.setInput('top', 'fx', 3);
    expect(model.error('top')).toMatch(/not on this body any more/);
  });

  it('makes nothing when suppressed, rather than handing the body through as a surface', async () => {
    const model = await topFaceOfBlock();
    model.graph.setSuppressed('top', true);
    expect(model.result('top').status).toBe('skipped');
  });
});

describe('offsetting a surface', () => {
  async function offsetTop(distance: number) {
    const model = await topFaceOfBlock();
    model.graph.addNode('surface.offset', { id: 'off', inputs: { distance } });
    model.graph.connect({ node: 'top', port: 'surface' }, { node: 'off', port: 'surface' });
    return model;
  }

  it('moves it along the way it faces, keeping its size where it is flat', async () => {
    const model = await offsetTop(5);
    expect(formOf(model.oc, model.shape('off'))).toBe('sheet');
    expect(model.area('off')).toBeCloseTo(2400, 6);
    expect(model.extent('off').min.z).toBeCloseTo(25, 6);
  });

  it('goes the other way for a negative distance', async () => {
    const model = await offsetTop(-5);
    expect(model.extent('off').max.z).toBeCloseTo(15, 6);
  });

  it('leaves the surface it was offset from where it was', async () => {
    const model = await offsetTop(5);
    expect(model.extent('top').min.z).toBeCloseTo(20, 9);
  });

  it('refuses a solid, and says how to get a surface of it', async () => {
    const model = await topFaceOfBlock();
    model.graph.addNode('surface.offset', { id: 'off', inputs: { distance: 5 } });
    model.graph.connect({ node: 'block', port: 'solid' }, { node: 'off', port: 'surface' });
    expect(model.error('off')).toMatch(/this is a solid — copy a face off it first/);
  });

  it('shortens a bent sheet on the inside of its bend, and rounds it on the outside', async () => {
    // An L swept 10 tall, drawn 40 along X then 20 along Y: it faces into the
    // bend, so a positive offset goes inside it and a negative one outside.
    const model = await extruded(OPEN_L, 'New surface');
    for (const distance of [2, -2]) {
      model.graph.addNode('surface.offset', { id: `off${distance}`, inputs: { distance } });
      model.graph.connect({ node: 'ex', port: 'solid' }, { node: `off${distance}`, port: 'surface' });
    }
    // Inside, both walls are 2 shorter: (38 + 18) × 10.
    expect(model.area('off2')).toBeCloseTo((38 + 18) * 10, 6);
    // Outside, the walls keep their lengths and the corner fills with a quarter
    // cylinder of radius 2, 10 tall.
    expect(model.area('off-2')).toBeCloseTo((40 + 20) * 10 + (Math.PI / 2) * 2 * 10, 6);
  });
});
