import { describe, expect, it } from 'vitest';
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
