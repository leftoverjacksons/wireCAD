import { describe, expect, it } from 'vitest';
import type { GeometryRef } from '../core/types.js';
import { kernelModel } from '../testing/model.js';
import { buildStarterModel } from '../ui/starter.js';
import { probeExtrude } from './contact.js';
import type { Shape } from './kernel.js';

/** A circle of radius 4 through the middle of the starter block's front face. */
const PLUG = Math.PI * 4 * 4 * 10;

/**
 * The starter block, bored, with a circle of radius 4 on the face that looks
 * down -Y: clear of the bore. And another far off on the ground plane.
 */
async function blockWithDot() {
  const model = await kernelModel();
  const { graph } = model;
  buildStarterModel(graph);
  const bore = graph.allNodes().find((node) => node.label === 'Bore')!.id;
  graph.addNode('face.plane', { id: 'front', inputs: { nx: 0, ny: -1, nz: 0, rank: 0 } });
  graph.connect({ node: bore, port: 'solid' }, { node: 'front', port: 'solid' });
  graph.addNode('sketch.circle', { id: 'dot', inputs: { radius: 4, u: 0, v: 0 } });
  graph.connect({ node: 'front', port: 'plane' }, { node: 'dot', port: 'plane' });
  graph.addNode('sketch.circle', { id: 'far', inputs: { radius: 4, u: 200, v: 0 } });

  const probe = (profile: string, distance: number) => {
    const sketch = model.result(profile).outputs.profile as GeometryRef;
    const normal = sketch.plane?.normal ?? { x: 0, y: 0, z: 1 };
    const found = probeExtrude(model.oc, sketch.handle as Shape, normal, distance);
    if (found === null) throw new Error('The probe measured nothing');
    try {
      return found.against(model.shape(bore));
    } finally {
      found.dispose();
    }
  };
  return { model, bore, probe };
}

describe('what an extrusion would meet', () => {
  it('stands on the face it was drawn on, reaching away from it', async () => {
    const { probe } = await blockWithDot();
    expect(probe('dot', 10)).toEqual({ overlap: 0, touches: true });
  });

  it('runs into the body when reaching back through that face, by the plug it would cut', async () => {
    const { probe } = await blockWithDot();
    const contact = probe('dot', -10);
    expect(contact?.touches).toBe(false);
    expect(contact?.overlap).toBeCloseTo(PLUG, 6);
  });

  it('meets nothing when drawn far from the body', async () => {
    const { probe } = await blockWithDot();
    expect(probe('far', 10)).toEqual({ overlap: 0, touches: false });
  });

  it('adds a boss when joined, and cuts a pocket when cut, of the same size', async () => {
    const { model, bore } = await blockWithDot();
    const { graph } = model;
    const block = model.volume(bore);
    graph.addNode('solid.extrude', { id: 'boss', inputs: { distance: 10, operation: 'Join' } });
    graph.addNode('solid.extrude', { id: 'pocket', inputs: { distance: -10, operation: 'Cut' } });
    for (const id of ['boss', 'pocket']) {
      graph.connect({ node: 'dot', port: 'profile' }, { node: id, port: 'profile' });
      graph.connect({ node: bore, port: 'solid' }, { node: id, port: 'target' });
    }
    expect(model.volume('boss')).toBeCloseTo(block + PLUG, 6);
    expect(model.volume('pocket')).toBeCloseTo(block - PLUG, 6);
    // The boss stands out of the front face, which is at y = 0.
    expect(model.extent('boss').min.y).toBeCloseTo(-10, 9);
  });
});
