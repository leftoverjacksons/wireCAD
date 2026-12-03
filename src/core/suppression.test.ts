import { describe, expect, it } from 'vitest';
import type { NodeStatus } from './evaluator.js';
import { Graph } from './graph.js';
import { NodeRegistry } from './registry.js';
import { heldBack } from './suppression.js';
import type { NodeSchema } from './types.js';

const schemas: NodeSchema[] = [
  {
    type: 'sketch',
    label: 'Sketch',
    category: 'Test',
    inputs: [],
    outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
  },
  {
    // Nothing passes through: a profile in, a solid out.
    type: 'extrude',
    label: 'Extrude',
    category: 'Test',
    inputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
  },
  {
    type: 'fillet',
    label: 'Fillet',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
  },
  {
    // Like the real extrude: a body it may act on is its way through.
    type: 'extrudeOnto',
    label: 'Extrude',
    category: 'Test',
    inputs: [
      { id: 'profile', label: 'Profile', type: 'sketch' },
      { id: 'target', label: 'Target', type: 'geometry' },
    ],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
  },
  {
    // The solid passes through Front; Back is left empty when held back.
    type: 'split',
    label: 'Split',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [
      { id: 'front', label: 'Front', type: 'geometry' },
      { id: 'back', label: 'Back', type: 'geometry' },
    ],
  },
];

function setup(): Graph {
  const registry = new NodeRegistry<NodeSchema>();
  registry.registerAll(schemas);
  return new Graph(registry);
}

const statuses = (map: Record<string, NodeStatus>) => (id: string) => map[id];

describe('what a suppressed node turns off', () => {
  it('is everything after a feature that hands nothing on', () => {
    const graph = setup();
    graph.addNode('sketch', { id: 's' });
    graph.addNode('extrude', { id: 'e' });
    graph.addNode('fillet', { id: 'f' });
    graph.addNode('fillet', { id: 'g' });
    graph.connect({ node: 's', port: 'profile' }, { node: 'e', port: 'profile' });
    graph.connect({ node: 'e', port: 'solid' }, { node: 'f', port: 'solid' });
    graph.connect({ node: 'f', port: 'result' }, { node: 'g', port: 'solid' });
    graph.setSuppressed('e', true);

    const off = heldBack(graph, statuses({ s: 'cached', e: 'skipped', f: 'skipped', g: 'skipped' }));
    expect([...off.nodes]).toEqual([
      ['f', 'e'],
      ['g', 'e'],
    ]);
    expect(off.edges.size).toBe(2);
  });

  it('is nothing after a feature that hands its input through', () => {
    const graph = setup();
    graph.addNode('sketch', { id: 's' });
    graph.addNode('extrude', { id: 'e' });
    graph.addNode('fillet', { id: 'f' });
    graph.addNode('fillet', { id: 'g' });
    graph.connect({ node: 's', port: 'profile' }, { node: 'e', port: 'profile' });
    graph.connect({ node: 'e', port: 'solid' }, { node: 'f', port: 'solid' });
    graph.connect({ node: 'f', port: 'result' }, { node: 'g', port: 'solid' });
    graph.setSuppressed('f', true);

    // The second fillet goes on, on the body as it was before the first.
    const off = heldBack(graph, statuses({ s: 'cached', e: 'cached', f: 'suppressed', g: 'evaluated' }));
    expect(off.nodes.size).toBe(0);
  });

  it('is what was built on the output a held-back split leaves empty', () => {
    const graph = setup();
    graph.addNode('sketch', { id: 's' });
    graph.addNode('extrude', { id: 'e' });
    graph.addNode('split', { id: 'x' });
    graph.addNode('fillet', { id: 'onFront' });
    graph.addNode('fillet', { id: 'onBack' });
    graph.connect({ node: 's', port: 'profile' }, { node: 'e', port: 'profile' });
    graph.connect({ node: 'e', port: 'solid' }, { node: 'x', port: 'solid' });
    graph.connect({ node: 'x', port: 'front' }, { node: 'onFront', port: 'solid' });
    graph.connect({ node: 'x', port: 'back' }, { node: 'onBack', port: 'solid' });
    graph.setSuppressed('x', true);

    const off = heldBack(
      graph,
      statuses({ s: 'cached', e: 'cached', x: 'suppressed', onFront: 'evaluated', onBack: 'error' }),
    );
    expect([...off.nodes]).toEqual([['onBack', 'x']]);
  });

  it('counts a way through with nothing wired into it as handing on nothing', () => {
    // A block made as a new body has no target: held back, it hands on nothing,
    // and the bore built on it fails for want of a body.
    const graph = setup();
    graph.addNode('sketch', { id: 's' });
    graph.addNode('extrudeOnto', { id: 'block' });
    graph.addNode('sketch', { id: 'circle' });
    graph.addNode('extrudeOnto', { id: 'bore' });
    graph.connect({ node: 's', port: 'profile' }, { node: 'block', port: 'profile' });
    graph.connect({ node: 'circle', port: 'profile' }, { node: 'bore', port: 'profile' });
    graph.connect({ node: 'block', port: 'solid' }, { node: 'bore', port: 'target' });
    graph.setSuppressed('block', true);

    const off = heldBack(
      graph,
      statuses({ s: 'cached', block: 'suppressed', circle: 'cached', bore: 'error' }),
    );
    expect([...off.nodes]).toEqual([['bore', 'block']]);
  });

  it('does not count a node that fails for reasons of its own', () => {
    const graph = setup();
    graph.addNode('sketch', { id: 's' });
    graph.addNode('extrude', { id: 'e' });
    graph.addNode('fillet', { id: 'f' });
    graph.connect({ node: 's', port: 'profile' }, { node: 'e', port: 'profile' });
    graph.connect({ node: 'e', port: 'solid' }, { node: 'f', port: 'solid' });
    // Nothing suppressed: the fillet's failure is its own.
    const off = heldBack(graph, statuses({ s: 'cached', e: 'cached', f: 'error' }));
    expect(off.nodes.size).toBe(0);
  });

  it('names the first suppressed node reached, when two would turn the same node off', () => {
    const graph = setup();
    graph.addNode('sketch', { id: 's' });
    graph.addNode('extrude', { id: 'e' });
    graph.addNode('fillet', { id: 'f' });
    graph.addNode('fillet', { id: 'g' });
    graph.connect({ node: 's', port: 'profile' }, { node: 'e', port: 'profile' });
    graph.connect({ node: 'e', port: 'solid' }, { node: 'f', port: 'solid' });
    graph.connect({ node: 'f', port: 'result' }, { node: 'g', port: 'solid' });
    graph.setSuppressed('e', true);
    graph.setSuppressed('f', true);

    const off = heldBack(graph, statuses({ s: 'cached', e: 'skipped', f: 'skipped', g: 'skipped' }));
    // The fillet is suppressed itself, not turned off; what follows it is
    // turned off by the extrude, the first thing that handed nothing on.
    expect(off.nodes.get('f')).toBeUndefined();
    expect(off.nodes.get('g')).toBe('e');
  });
});
