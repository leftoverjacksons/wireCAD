import { describe, expect, it } from 'vitest';
import { bodyKey } from './body.js';
import { bodiesOf, originOf, renameBody } from './bodies.js';
import { planDisplay } from './display.js';
import { Graph } from './graph.js';
import { NodeRegistry } from './registry.js';
import type { NodeDefinition } from './types.js';

const none = () => ({});

/** Stand-ins shaped like the real nodes: the same ports in the same order. */
const nodes: NodeDefinition[] = [
  {
    type: 'test.sketch',
    label: 'Sketch',
    category: 'Test',
    inputs: [],
    outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
    evaluate: none,
  },
  {
    // The real extrude: a profile, an operation, and a body it may act on.
    type: 'test.extrude',
    label: 'Extrude',
    category: 'Test',
    inputs: [
      { id: 'profile', label: 'Profile', type: 'sketch' },
      { id: 'operation', label: 'Operation', type: 'string', default: 'New body' },
      { id: 'target', label: 'Target', type: 'geometry' },
    ],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    evaluate: none,
  },
  {
    type: 'test.fillet',
    label: 'Fillet',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
    evaluate: none,
  },
  {
    type: 'test.union',
    label: 'Union',
    category: 'Test',
    inputs: [
      { id: 'base', label: 'Base', type: 'geometry' },
      { id: 'tool', label: 'Tool', type: 'geometry' },
    ],
    outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
    evaluate: none,
  },
  {
    type: 'test.split',
    label: 'Split Body',
    category: 'Test',
    inputs: [
      { id: 'solid', label: 'Solid', type: 'geometry' },
      { id: 'plane', label: 'Plane', type: 'plane' },
      { id: 'frontName', label: 'Front name', type: 'string', default: '', cosmetic: true },
      { id: 'backName', label: 'Back name', type: 'string', default: '', cosmetic: true },
    ],
    outputs: [
      { id: 'front', label: 'Front', type: 'geometry' },
      { id: 'back', label: 'Back', type: 'geometry' },
    ],
    evaluate: none,
  },
  {
    // Reads a body without making another out of it, like a face reference.
    type: 'test.reader',
    label: 'Reader',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'plane', label: 'Plane', type: 'plane' }],
    evaluate: none,
  },
  {
    // Reads a body to make one of its own, like a face copied off as a surface.
    type: 'test.copy',
    label: 'Copy',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry', keeps: true }],
    outputs: [{ id: 'surface', label: 'Surface', type: 'geometry' }],
    evaluate: none,
  },
];

function setup(): Graph {
  const registry = new NodeRegistry();
  registry.registerAll(nodes);
  return new Graph(registry);
}

/** Sketch → Block, a new body. */
function block(graph: Graph, label = 'Block') {
  const sketch = graph.addNode('test.sketch');
  const solid = graph.addNode('test.extrude', { label });
  graph.connect({ node: sketch.id, port: 'profile' }, { node: solid.id, port: 'profile' });
  return solid.id;
}

const names = (graph: Graph) => bodiesOf(graph).map((entry) => entry.name);

describe('which bodies a design has', () => {
  it('is one body for one extrude', () => {
    const graph = setup();
    block(graph);
    expect(names(graph)).toEqual(['Block']);
  });

  it('keeps a body’s name through the features that modify it', () => {
    const graph = setup();
    const solid = block(graph);
    const round = graph.addNode('test.fillet', { label: 'Round' });
    graph.connect({ node: solid, port: 'solid' }, { node: round.id, port: 'solid' });

    const [entry] = bodiesOf(graph);
    expect(entry?.name).toBe('Block');
    // It is drawn from the fillet, and was born at the block.
    expect(entry?.body).toBe(bodyKey(round.id, 'result'));
    expect(entry?.origin).toBe(bodyKey(solid, 'solid'));
  });

  it('carries the target through a cut and lets the tool go', () => {
    const graph = setup();
    const solid = block(graph);
    const sketch = graph.addNode('test.sketch');
    const bore = graph.addNode('test.extrude', { label: 'Bore', inputs: { operation: 'Cut' } });
    graph.connect({ node: sketch.id, port: 'profile' }, { node: bore.id, port: 'profile' });
    graph.connect({ node: solid, port: 'solid' }, { node: bore.id, port: 'target' });

    expect(names(graph)).toEqual(['Block']);
  });

  it('makes one body of two joined, named after the base', () => {
    const graph = setup();
    const base = block(graph, 'Base');
    const tool = block(graph, 'Boss');
    const union = graph.addNode('test.union');
    graph.connect({ node: base, port: 'solid' }, { node: union.id, port: 'base' });
    graph.connect({ node: tool, port: 'solid' }, { node: union.id, port: 'tool' });

    expect(names(graph)).toEqual(['Base']);
  });

  it('counts an extrude making a new body as new, whatever it was pointed at', () => {
    const graph = setup();
    const first = block(graph, 'First');
    const sketch = graph.addNode('test.sketch');
    const second = graph.addNode('test.extrude', { label: 'Second' });
    graph.connect({ node: sketch.id, port: 'profile' }, { node: second.id, port: 'profile' });
    graph.connect({ node: first, port: 'solid' }, { node: second.id, port: 'target' });

    expect(originOf(graph, bodyKey(second.id, 'solid'))).toBe(bodyKey(second.id, 'solid'));
  });

  it('makes two bodies of a split, each new and named by its side', () => {
    const graph = setup();
    const solid = block(graph);
    const split = graph.addNode('test.split');
    graph.connect({ node: solid, port: 'solid' }, { node: split.id, port: 'solid' });

    expect(names(graph)).toEqual(['Split Body · Front', 'Split Body · Back']);
  });

  it('follows one half of a split through what is done to it', () => {
    const graph = setup();
    const solid = block(graph);
    const split = graph.addNode('test.split', { label: 'Lid line' });
    graph.connect({ node: solid, port: 'solid' }, { node: split.id, port: 'solid' });
    const round = graph.addNode('test.fillet');
    graph.connect({ node: split.id, port: 'front' }, { node: round.id, port: 'solid' });

    const entries = bodiesOf(graph);
    // Front first, though the front is the one worked on since.
    expect(entries.map((entry) => entry.name)).toEqual(['Lid line · Front', 'Lid line · Back']);
    expect(entries.find((entry) => entry.name === 'Lid line · Front')?.body).toBe(
      bodyKey(round.id, 'result'),
    );
  });

  it('calls each half of a split by the name it was given, and the other by its side', () => {
    const graph = setup();
    const solid = block(graph);
    const split = graph.addNode('test.split', { inputs: { frontName: 'Lid' } });
    graph.connect({ node: solid, port: 'solid' }, { node: split.id, port: 'solid' });

    expect(names(graph)).toEqual(['Lid', 'Split Body · Back']);
  });

  it('renames a half of a split without renaming the other', () => {
    const graph = setup();
    const solid = block(graph);
    const split = graph.addNode('test.split');
    graph.connect({ node: solid, port: 'solid' }, { node: split.id, port: 'solid' });
    renameBody(graph, bodyKey(split.id, 'back'), 'Base');

    expect(names(graph)).toEqual(['Split Body · Front', 'Base']);
    // And an empty name hands it back to its side.
    renameBody(graph, bodyKey(split.id, 'back'), '  ');
    expect(names(graph)).toEqual(['Split Body · Front', 'Split Body · Back']);
  });

  it('renames a body with no name of its own by renaming the node it was born at', () => {
    const graph = setup();
    const solid = block(graph);
    renameBody(graph, bodyKey(solid, 'solid'), 'Housing');

    expect(graph.getNode(solid)?.label).toBe('Housing');
    expect(names(graph)).toEqual(['Housing']);
  });

  it('still lists a body something only reads', () => {
    const graph = setup();
    const solid = block(graph);
    const reader = graph.addNode('test.reader');
    graph.connect({ node: solid, port: 'solid' }, { node: reader.id, port: 'solid' });

    expect(names(graph)).toEqual(['Block']);
  });

  it('makes a new body of what is made from a body only read, and keeps the one read', () => {
    const graph = setup();
    const solid = block(graph);
    const copy = graph.addNode('test.copy', { label: 'Lid face' });
    graph.connect({ node: solid, port: 'solid' }, { node: copy.id, port: 'solid' });

    expect(names(graph)).toEqual(['Block', 'Lid face']);
    expect(originOf(graph, bodyKey(copy.id, 'surface'))).toBe(bodyKey(copy.id, 'surface'));
  });

  it('still lists a hidden body, and says it is hidden', () => {
    const graph = setup();
    const solid = block(graph);
    graph.setVisibility(solid, false);

    expect(bodiesOf(graph)).toMatchObject([{ name: 'Block', hidden: true }]);
  });

  it('lists bodies in the order they were born, not the order they were last changed', () => {
    const graph = setup();
    const first = block(graph, 'First');
    block(graph, 'Second');
    // Modifying the first adds a node after the second; it is still first.
    const round = graph.addNode('test.fillet');
    graph.connect({ node: first, port: 'solid' }, { node: round.id, port: 'solid' });

    expect(names(graph)).toEqual(['First', 'Second']);
  });
});

describe('which bodies a design has, rolled back', () => {
  /** Base and Boss, joined; then the joined body filleted. */
  function joinedAndRounded(graph: Graph) {
    const base = block(graph, 'Base');
    const boss = block(graph, 'Boss');
    const union = graph.addNode('test.union');
    graph.connect({ node: base, port: 'solid' }, { node: union.id, port: 'base' });
    graph.connect({ node: boss, port: 'solid' }, { node: union.id, port: 'tool' });
    const round = graph.addNode('test.fillet');
    graph.connect({ node: union.id, port: 'result' }, { node: round.id, port: 'solid' });
    return { base, boss, union: union.id, round: round.id };
  }

  it('lists, at every marker, exactly the bodies the view draws as the model', () => {
    const graph = setup();
    const ids = joinedAndRounded(graph);
    for (const marker of [null, ...Object.values(ids)]) {
      const drawn = [...planDisplay(graph, { rolledBackTo: marker }).entries()]
        .filter(([, shown]) => shown.mode === 'model' && shown.kind === 'solid')
        .map(([body]) => body)
        .sort();
      const listed = bodiesOf(graph, marker).map((entry) => entry.body).sort();
      expect({ marker, listed }).toEqual({ marker, listed: drawn });
    }
  });

  it('lists a body as it stood at the marker, not as later features left it', () => {
    const graph = setup();
    const { union } = joinedAndRounded(graph);
    const [entry, ...rest] = bodiesOf(graph, union);
    expect(rest).toEqual([]);
    expect(entry?.body).toBe(bodyKey(union, 'result'));
    expect(entry?.name).toBe('Base');
  });

  it('leaves out a body made after the marker', () => {
    const graph = setup();
    const first = block(graph, 'First');
    block(graph, 'Later');
    // Wired after the first only by order of building: nothing reads it, so
    // rolling back to the first does not touch it. A body downstream does go.
    const round = graph.addNode('test.fillet', { label: 'Round' });
    graph.connect({ node: first, port: 'solid' }, { node: round.id, port: 'solid' });
    const copy = graph.addNode('test.copy');
    graph.connect({ node: round.id, port: 'result' }, { node: copy.id, port: 'solid' });
    expect(bodiesOf(graph).map((entry) => entry.body)).toContain(bodyKey(copy.id, 'surface'));
    const at = bodiesOf(graph, first).map((entry) => entry.body);
    expect(at).toContain(bodyKey(first, 'solid'));
    expect(at).not.toContain(bodyKey(copy.id, 'surface'));
    expect(at).not.toContain(bodyKey(round.id, 'result'));
  });
});
