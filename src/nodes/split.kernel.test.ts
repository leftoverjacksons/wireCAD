import { describe, expect, it } from 'vitest';
import { addPieces, piecesOf } from '../core/pieces.js';
import { kernelModel } from '../testing/model.js';

/** A 60 × 40 × 20 block on the XY plane, and a plane `cutAt` above it, split. */
async function splitBlock(cutAt: number) {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 20 } });
  graph.addNode('plane.offset', { id: 'cut', inputs: { distance: cutAt } });
  graph.addNode('solid.split', { id: 'split' });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'cut', port: 'plane' });
  graph.connect({ node: 'block', port: 'solid' }, { node: 'split', port: 'solid' });
  graph.connect({ node: 'cut', port: 'plane' }, { node: 'split', port: 'plane' });
  return model;
}

describe('Split Body, on the real kernel', () => {
  it('cuts a 60 × 40 × 20 block at Z = 8 into 28800 mm³ in front and 19200 behind', async () => {
    const model = await splitBlock(8);
    // The normal points up, so the front is the 12 mm above the plane.
    expect(model.volume('split', 'front')).toBeCloseTo(28800, 6);
    expect(model.volume('split', 'back')).toBeCloseTo(19200, 6);
    expect(model.extent('split', 'front').min.z).toBeCloseTo(8, 9);
    expect(model.extent('split', 'back').max.z).toBeCloseTo(8, 9);
  });

  it('refuses a plane above the block rather than passing the block on whole', async () => {
    const model = await splitBlock(30);
    expect(model.result('split').status).toBe('error');
    expect(model.error('split')).toMatch(/does not cross/);
  });
});

describe('a split\u2019s pieces, on the real kernel', () => {
  it('hand on each half unchanged, under a node of its own', async () => {
    const model = await splitBlock(8);
    addPieces(model.graph, 'split');
    const pieces = piecesOf(model.graph, 'split');
    expect(model.volume(pieces.get('front')!)).toBeCloseTo(28800, 6);
    expect(model.volume(pieces.get('back')!)).toBeCloseTo(19200, 6);
    expect(model.extent(pieces.get('front')!).min.z).toBeCloseTo(8, 9);
  });

  it('hold a handle of their own, which outlives the split\u2019s', async () => {
    const model = await splitBlock(8);
    addPieces(model.graph, 'split');
    const front = piecesOf(model.graph, 'split').get('front')!;
    const mine = model.shape(front);
    const theirs = model.shape('split', 'front');
    expect(mine).not.toBe(theirs);
    // Freed as the cache would free it. Were the piece handing on this very
    // handle, the next read would be of freed memory.
    theirs.delete!();
    expect(model.volume(front)).toBeCloseTo(28800, 6);
  });

  it('can be moved one at a time', async () => {
    const model = await splitBlock(8);
    addPieces(model.graph, 'split');
    const front = piecesOf(model.graph, 'split').get('front')!;
    model.graph.addNode('solid.move', { id: 'move', inputs: { dz: 5 } });
    model.graph.connect({ node: front, port: 'solid' }, { node: 'move', port: 'solid' });
    expect(model.extent('move').min.z).toBeCloseTo(13, 9);
    expect(model.extent(piecesOf(model.graph, 'split').get('back')!).max.z).toBeCloseTo(8, 9);
  });

  it('say plainly that nothing reaches the back when the split is suppressed', async () => {
    const model = await splitBlock(8);
    addPieces(model.graph, 'split');
    model.graph.setSuppressed('split', true);
    const pieces = piecesOf(model.graph, 'split');
    expect(model.volume(pieces.get('front')!)).toBeCloseTo(48000, 6);
    expect(model.error(pieces.get('back')!)).toMatch(/made nothing on this side/);
  });
});

/**
 * The same block, split by a surface swept up from a curve drawn 5 below it
 * and 30 tall, so the sheet reaches past the block above and below. `points`
 * are U, V pairs in order along the curve.
 */
async function splitBySurface(points: number[]) {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 20 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });

  graph.addNode('plane.offset', { id: 'below', inputs: { distance: -5 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'below', port: 'plane' });
  const lines: Array<[string, number, number]> = [];
  for (let i = 0; i + 1 < points.length / 2; i++) lines.push(['line', i, i + 1]);
  graph.addNode('sketch.constrained', {
    id: 'curve',
    inputs: { points, entities: lines, constraints: [], dims: [] },
  });
  graph.connect({ node: 'below', port: 'plane' }, { node: 'curve', port: 'plane' });
  graph.addNode('solid.extrude', { id: 'sheet', inputs: { distance: 30, operation: 'New surface' } });
  graph.connect({ node: 'curve', port: 'profile' }, { node: 'sheet', port: 'profile' });

  graph.addNode('solid.split', { id: 'split' });
  graph.connect({ node: 'block', port: 'solid' }, { node: 'split', port: 'solid' });
  graph.connect({ node: 'sheet', port: 'solid' }, { node: 'split', port: 'surface' });
  return model;
}

describe('Split Body by a surface, on the real kernel', () => {
  it('cuts along a flat sheet, the front being the side the sheet faces', async () => {
    // A line along +X at Y = 20, swept up: a wall facing +Y.
    const model = await splitBySurface([-10, 20, 70, 20]);
    expect(model.volume('split', 'front')).toBeCloseTo(24000, 4);
    expect(model.volume('split', 'back')).toBeCloseTo(24000, 4);
    expect(model.extent('split', 'front').min.y).toBeCloseTo(20, 6);
    expect(model.extent('split', 'back').max.y).toBeCloseTo(20, 6);
  });

  it('cuts a corner off along a bent sheet, placing the L-shaped rest in front', async () => {
    // Up X = 40, then along Y = 30: the sheet bends round the corner X 40–60,
    // Y 0–30, and faces away from it. What is left is an L, whose centre of
    // mass is no guide to its side.
    const model = await splitBySurface([40, -10, 40, 30, 70, 30]);
    expect(model.volume('split', 'back')).toBeCloseTo(20 * 30 * 20, 4);
    expect(model.volume('split', 'front')).toBeCloseTo(48000 - 12000, 4);
    const corner = model.extent('split', 'back');
    expect(corner.min.x).toBeCloseTo(40, 6);
    expect(corner.max.y).toBeCloseTo(30, 6);
  });

  it('swaps front and back when the curve is drawn the other way round', async () => {
    const model = await splitBySurface([70, 20, -10, 20]);
    expect(model.extent('split', 'front').max.y).toBeCloseTo(20, 6);
    expect(model.extent('split', 'back').min.y).toBeCloseTo(20, 6);
  });

  it('leaves the surface it cut with as it was', async () => {
    const model = await splitBySurface([-10, 20, 70, 20]);
    expect(model.area('sheet')).toBeCloseTo(80 * 30, 6);
  });

  it('refuses a surface that stops inside the body, which would only notch it', async () => {
    const model = await splitBySurface([-10, 20, 30, 20]);
    expect(model.error('split')).toMatch(/does not cut right through/);
  });

  it('refuses a plane and a surface at once', async () => {
    const model = await splitBySurface([-10, 20, 70, 20]);
    model.graph.addNode('plane.offset', { id: 'cut', inputs: { distance: 8 } });
    model.graph.connect({ node: 'xy', port: 'plane' }, { node: 'cut', port: 'plane' });
    model.graph.connect({ node: 'cut', port: 'plane' }, { node: 'split', port: 'plane' });
    expect(model.error('split')).toMatch(/a plane or a surface, not both/);
  });

  it('refuses a solid offered as the surface', async () => {
    const model = await splitBySurface([-10, 20, 70, 20]);
    const sheet = model.graph.incomingEdge('split', 'surface')!;
    model.graph.disconnect(sheet.id);
    model.graph.addNode('sketch.rectangle', { id: 'r2', inputs: { width: 5, height: 5 } });
    model.graph.addNode('solid.extrude', { id: 'cube', inputs: { distance: 5 } });
    model.graph.connect({ node: 'r2', port: 'profile' }, { node: 'cube', port: 'profile' });
    model.graph.connect({ node: 'cube', port: 'solid' }, { node: 'split', port: 'surface' });
    expect(model.error('split')).toMatch(/cuts with a surface, and this is a solid/);
  });
});
