import { beforeAll, describe, expect, it } from 'vitest';
import { Evaluator } from '../core/evaluator.js';
import { Graph } from '../core/graph.js';
import { NodeRegistry } from '../core/registry.js';
import type { NodeId } from '../core/types.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { shapeOf } from '../geometry/kernel.js';
import { loadTestKernel } from '../testing/kernel.js';
import { planeNodes } from './plane.js';
import { createGeometryNodes } from './solid.js';
import { createSplitNodes } from './split.js';

let oc: OpenCascadeInstance;
let registry: NodeRegistry;

beforeAll(async () => {
  oc = await loadTestKernel();
  registry = new NodeRegistry();
  registry.registerAll(planeNodes);
  registry.registerAll(createGeometryNodes(oc));
  registry.registerAll(createSplitNodes(oc));
});

function volumeOf(shape: Shape): number {
  const props = new oc.GProp_GProps_1();
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  const volume = props.Mass() as number;
  props.delete();
  return volume;
}

/** A 60 × 40 × 20 block on the XY plane, and a plane `cutAt` above it, split. */
function splitBlock(cutAt: number) {
  const graph = new Graph(registry);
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
  const { results } = new Evaluator(registry).evaluate(graph);
  return (id: NodeId) => results.get(id)!;
}

describe('Split Body, on the real kernel', () => {
  it('cuts a 60 × 40 × 20 block at Z = 8 into 28800 mm³ in front and 19200 behind', () => {
    const result = splitBlock(8);
    expect(result('block').error).toBeUndefined();
    expect(volumeOf(shapeOf(result('block').outputs.solid!, 'solid'))).toBeCloseTo(48000, 6);

    const split = result('split');
    expect(split.error).toBeUndefined();
    // The normal points up, so the front is the 12 mm above the plane.
    expect(volumeOf(shapeOf(split.outputs.front!, 'front'))).toBeCloseTo(28800, 6);
    expect(volumeOf(shapeOf(split.outputs.back!, 'back'))).toBeCloseTo(19200, 6);
  });

  it('refuses a plane above the block rather than passing the block on whole', () => {
    const split = splitBlock(30)('split');
    expect(split.status).toBe('error');
    expect(split.error).toMatch(/does not cross/);
  });
});
