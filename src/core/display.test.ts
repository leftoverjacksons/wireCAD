import { describe, expect, it } from 'vitest';
import { bodyKey } from './body.js';
import { planDisplay, visibilityFor } from './display.js';
import { Graph } from './graph.js';
import { NodeRegistry } from './registry.js';
import type { NodeDefinition, NodeId } from './types.js';

const nodes: NodeDefinition[] = [
  {
    type: 'test.sketch',
    label: 'Sketch',
    category: 'Test',
    inputs: [],
    outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
    evaluate: () => ({ profile: null }),
  },
  {
    type: 'test.extrude',
    label: 'Extrude',
    category: 'Test',
    inputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    evaluate: () => ({ solid: null }),
  },
  {
    type: 'test.fillet',
    label: 'Fillet',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
    evaluate: () => ({ result: null }),
  },
  {
    // Shaped like the real extrude: it cuts a body with a profile.
    type: 'test.bore',
    label: 'Bore',
    category: 'Test',
    inputs: [
      { id: 'target', label: 'Target', type: 'geometry' },
      { id: 'profile', label: 'Profile', type: 'sketch' },
    ],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    evaluate: () => ({ solid: null }),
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
    evaluate: () => ({ result: null }),
  },
  {
    // Reads a solid without standing in for it, like a face selector.
    type: 'test.reader',
    label: 'Reader',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'where', label: 'Where', type: 'plane' }],
    evaluate: () => ({ where: null }),
  },
  {
    // Shaped like a split: one solid in, two out.
    type: 'test.split',
    label: 'Split',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [
      { id: 'front', label: 'Front', type: 'geometry' },
      { id: 'back', label: 'Back', type: 'geometry' },
    ],
    evaluate: () => ({ front: null, back: null }),
  },
  {
    // Reads a body to make one of its own, like a face copied off as a surface.
    type: 'test.copy',
    label: 'Copy',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry', keeps: true }],
    outputs: [{ id: 'surface', label: 'Surface', type: 'geometry' }],
    evaluate: () => ({ surface: null }),
  },
];

function setup(): Graph {
  const registry = new NodeRegistry();
  registry.registerAll(nodes);
  return new Graph(registry);
}

/** Sketch → Block → Bore → Round, a chain of four. */
function chain(graph: Graph) {
  const sketch = graph.addNode('test.sketch', { label: 'Sketch' });
  const block = graph.addNode('test.extrude', { label: 'Block' });
  const bore = graph.addNode('test.fillet', { label: 'Bore' });
  const round = graph.addNode('test.fillet', { label: 'Round' });
  graph.connect({ node: sketch.id, port: 'profile' }, { node: block.id, port: 'profile' });
  graph.connect({ node: block.id, port: 'solid' }, { node: bore.id, port: 'solid' });
  graph.connect({ node: bore.id, port: 'result' }, { node: round.id, port: 'solid' });
  return { sketch: sketch.id, block: block.id, bore: bore.id, round: round.id };
}

const modes = (graph: Graph, options = {}): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const shown of planDisplay(graph, options).values()) {
    const label = graph.requireNode(shown.nodeId).label ?? shown.nodeId;
    // A node with one body is named by itself; one with several, by each port.
    const several = graph.schemaOf(shown.nodeId).outputs.length > 1;
    out[several ? `${label}.${shown.portId}` : label] = shown.mode;
  }
  return out;
};

describe('what the model draws on its own', () => {
  it('shows the end of the chain and nothing before it', () => {
    const graph = setup();
    chain(graph);

    expect(modes(graph)).toEqual({ Round: 'model' });
  });

  it('keeps a body something only reads', () => {
    const graph = setup();
    const { round } = chain(graph);
    const reader = graph.addNode('test.reader', { label: 'Reader' });
    graph.connect({ node: round, port: 'result' }, { node: reader.id, port: 'solid' });

    // A face selector takes nothing away, so what it reads stays on screen.
    expect(modes(graph)).toEqual({ Round: 'model' });
  });

  it('keeps a body something reads to make a body of its own, and shows both', () => {
    const graph = setup();
    const { round } = chain(graph);
    const copy = graph.addNode('test.copy', { label: 'Copy' });
    graph.connect({ node: round, port: 'result' }, { node: copy.id, port: 'solid' });

    expect(modes(graph)).toEqual({ Round: 'model', Copy: 'model' });
  });

  it('obeys a node told to show or hide', () => {
    const graph = setup();
    const { block, round } = chain(graph);
    graph.setVisibility(block, true);
    graph.setVisibility(round, false);

    expect(modes(graph)).toEqual({ Block: 'model' });
  });
});

describe('hiding and showing a node', () => {
  it('hands a body shown again back to the rule, so a later feature still replaces it', () => {
    const graph = setup();
    const { round } = chain(graph);
    graph.setVisibility(round, visibilityFor(graph, round, false));
    graph.setVisibility(round, visibilityFor(graph, round, true));
    expect(graph.requireNode(round).visible).toBeUndefined();

    // The case the owner met: hidden, shown, then moved, and both on screen.
    const move = graph.addNode('test.fillet', { label: 'Move' });
    graph.connect({ node: round, port: 'result' }, { node: move.id, port: 'solid' });
    expect(modes(graph)).toEqual({ Move: 'model' });
  });

  it('pins only what goes against the rule', () => {
    const graph = setup();
    const { block, round } = chain(graph);

    expect(visibilityFor(graph, round, false)).toBe(false);
    expect(visibilityFor(graph, block, true)).toBe(true);
    expect(visibilityFor(graph, block, false)).toBeUndefined();
  });

  it('judges by the rule, not by a flag already on the node', () => {
    const graph = setup();
    const { block } = chain(graph);
    graph.setVisibility(block, true);

    expect(visibilityFor(graph, block, false)).toBeUndefined();
  });

  it('asks the rule as the view is rolled back', () => {
    const graph = setup();
    const { block } = chain(graph);

    // Looked at, Block is drawn without being asked; hiding it needs a pin.
    expect(visibilityFor(graph, block, true, block)).toBeUndefined();
    expect(visibilityFor(graph, block, false, block)).toBe(false);
  });
});

describe('rolling the view back to a node', () => {
  it('puts that node’s own result back on screen', () => {
    const graph = setup();
    const { block } = chain(graph);

    // Everything downstream of the block is absent, so nothing is standing in
    // for it any more.
    expect(modes(graph, { rolledBackTo: block }).Block).toBe('model');
  });

  it('outlines what is built on it, once', () => {
    const graph = setup();
    const { block } = chain(graph);

    // The cone is two nodes deep, but only its end is the model as it stands:
    // outlining both would draw the same body twice.
    expect(modes(graph, { rolledBackTo: block })).toEqual({ Block: 'model', Round: 'outline' });
  });

  it('outlines another branch made after it, as not having happened yet', () => {
    const graph = setup();
    const { block } = chain(graph);
    const other = graph.addNode('test.sketch', { label: 'Elsewhere' });
    const apart = graph.addNode('test.extrude', { label: 'Apart' });
    graph.connect({ node: other.id, port: 'profile' }, { node: apart.id, port: 'profile' });

    // A strict timeline: it was made after the block, so going back to the
    // block goes back to before it; it is outlined as part of the model now.
    expect(modes(graph, { rolledBackTo: block })).toEqual({
      Block: 'model',
      Round: 'outline',
      Apart: 'outline',
    });
  });

  it('keeps another branch made before it', () => {
    const graph = setup();
    const other = graph.addNode('test.sketch', { label: 'Elsewhere' });
    const apart = graph.addNode('test.extrude', { label: 'Apart' });
    graph.connect({ node: other.id, port: 'profile' }, { node: apart.id, port: 'profile' });
    const { block } = chain(graph);

    expect(modes(graph, { rolledBackTo: block })).toEqual({
      Apart: 'model',
      Block: 'model',
      Round: 'outline',
    });
  });

  it('puts a node placed after the marker at that point in time', () => {
    const graph = setup();
    const { block } = chain(graph);
    const other = graph.addNode('test.sketch', { label: 'Elsewhere' });
    const apart = graph.addNode('test.extrude', { label: 'Apart' });
    graph.connect({ node: other.id, port: 'profile' }, { node: apart.id, port: 'profile' });
    graph.placeAfter(other.id, block);
    graph.placeAfter(apart.id, other.id);

    // Rolled back to the block, it is after it; rolled back to it, the block
    // had happened and what was built on the block had not.
    expect(modes(graph, { rolledBackTo: block }).Apart).toBe('outline');
    expect(modes(graph, { rolledBackTo: apart.id })).toEqual({
      Block: 'model',
      Apart: 'model',
      Round: 'outline',
    });
  });

  it('counts what an earlier node is made from as having happened, wherever it sits', () => {
    const graph = setup();
    const block = graph.addNode('test.extrude', { label: 'Block' });
    const round = graph.addNode('test.fillet', { label: 'Round' });
    graph.connect({ node: block.id, port: 'solid' }, { node: round.id, port: 'solid' });
    // Its profile added afterwards and wired in under it.
    const sketch = graph.addNode('test.sketch', { label: 'Sketch' });
    graph.connect({ node: sketch.id, port: 'profile' }, { node: block.id, port: 'profile' });

    expect(modes(graph, { rolledBackTo: block.id })).toEqual({ Block: 'model', Round: 'outline' });
  });

  it('is the ordinary view when rolled back to the end', () => {
    const graph = setup();
    const { round } = chain(graph);

    expect(modes(graph, { rolledBackTo: round })).toEqual(modes(graph));
  });

  it('draws the node it is looking at even when that node is hidden', () => {
    const graph = setup();
    const { block } = chain(graph);
    graph.setVisibility(block, false);

    // Hiding answers "is this in the way of the model". Rolling back to it is
    // asking to see that feature, which the flag has nothing to say about.
    expect(modes(graph, { rolledBackTo: block }).Block).toBe('model');
  });

  it('ignores a marker on a node that has gone', () => {
    const graph = setup();
    const { bore } = chain(graph);
    graph.removeNode(bore);

    expect(modes(graph, { rolledBackTo: bore })).toEqual({ Block: 'model', Round: 'model' });
  });

  it('leaves out what was only ever drawn for an absent feature', () => {
    const graph = setup();
    const outline = graph.addNode('test.sketch', { label: 'Outline' });
    const block = graph.addNode('test.extrude', { label: 'Block' });
    const circle = graph.addNode('test.sketch', { label: 'Bore profile' });
    const bore = graph.addNode('test.bore', { label: 'Bore' });
    graph.connect({ node: outline.id, port: 'profile' }, { node: block.id, port: 'profile' });
    graph.connect({ node: block.id, port: 'solid' }, { node: bore.id, port: 'target' });
    graph.connect({ node: circle.id, port: 'profile' }, { node: bore.id, port: 'profile' });

    // The circle is not downstream of the block — it is a branch of its own —
    // but it exists only for the bore. With the bore absent it would otherwise
    // reappear as a ring floating in space, nothing being left to read it.
    expect(modes(graph, { rolledBackTo: block.id })).toEqual({
      Block: 'model',
      Bore: 'outline',
    });
  });

  /** A plate, then a boss, then the boss unioned onto the plate. */
  function plateAndBoss(graph: Graph) {
    const plateSketch = graph.addNode('test.sketch', { label: 'Plate sketch' });
    const plate = graph.addNode('test.extrude', { label: 'Plate' });
    const bossSketch = graph.addNode('test.sketch', { label: 'Boss sketch' });
    const boss = graph.addNode('test.extrude', { label: 'Boss' });
    const union = graph.addNode('test.union', { label: 'Union' });
    graph.connect({ node: plateSketch.id, port: 'profile' }, { node: plate.id, port: 'profile' });
    graph.connect({ node: bossSketch.id, port: 'profile' }, { node: boss.id, port: 'profile' });
    graph.connect({ node: plate.id, port: 'solid' }, { node: union.id, port: 'base' });
    graph.connect({ node: boss.id, port: 'solid' }, { node: union.id, port: 'tool' });
    return { plate: plate.id, boss: boss.id };
  }

  it('keeps what was made before the marker, though only something after it reads it', () => {
    const graph = setup();
    const { boss } = plateAndBoss(graph);

    // The plate came first; going back to the boss is going back to a model
    // that had both.
    expect(modes(graph, { rolledBackTo: boss })).toEqual({
      Plate: 'model',
      Boss: 'model',
      Union: 'outline',
    });
  });

  it('leaves out what was made after the marker and read only by what is absent', () => {
    const graph = setup();
    const { plate } = plateAndBoss(graph);

    // The boss was made after the plate, and exists only to be joined to it.
    expect(modes(graph, { rolledBackTo: plate })).toEqual({ Plate: 'model', Union: 'outline' });
  });

  it('shows a profile again when what extruded it is absent', () => {
    const graph = setup();
    const { sketch } = chain(graph);

    expect(modes(graph, { rolledBackTo: sketch })).toEqual({
      Sketch: 'model',
      Round: 'outline',
    });
  });
});

describe('a node somebody asked to see', () => {
  it('is shown, and says it is only there because it was asked for', () => {
    const graph = setup();
    const { block } = chain(graph);

    const plan = planDisplay(graph, { pinned: new Set<NodeId>([block]) });
    expect(plan.get(bodyKey(block, 'solid'))?.mode).toBe('asked');
  });

  it('does not override being the model already', () => {
    const graph = setup();
    const { round } = chain(graph);

    const plan = planDisplay(graph, { pinned: new Set<NodeId>([round]) });
    expect(plan.get(bodyKey(round, 'result'))?.mode).toBe('model');
  });
});

describe('a node that makes more than one body', () => {
  /** Block → Split, with each half free to be read or not. */
  function split(graph: Graph) {
    const { block } = chain(graph);
    // The chain's bore and round are not wanted here; start the split off the block.
    const halves = graph.addNode('test.split', { label: 'Split' });
    graph.connect({ node: block, port: 'solid' }, { node: halves.id, port: 'solid' });
    return { block, split: halves.id };
  }

  it('draws each body it makes', () => {
    const graph = setup();
    split(graph);

    expect(modes(graph)).toMatchObject({ 'Split.front': 'model', 'Split.back': 'model' });
  });

  it('lets one half be replaced while the other stays', () => {
    const graph = setup();
    const { split: node } = split(graph);
    const round = graph.addNode('test.fillet', { label: 'Rounded front' });
    graph.connect({ node, port: 'front' }, { node: round.id, port: 'solid' });

    const shown = modes(graph);
    expect(shown['Split.front']).toBeUndefined();
    expect(shown['Split.back']).toBe('model');
    expect(shown['Rounded front']).toBe('model');
  });

  it('is still the model when rolled back past what read one half, if the other is unread', () => {
    const graph = setup();
    const { split: node } = split(graph);
    // A bore cut into the front half, from a profile of its own.
    const sketch = graph.addNode('test.sketch', { label: 'Bore sketch' });
    const bore = graph.addNode('test.bore', { label: 'Bore' });
    graph.connect({ node, port: 'front' }, { node: bore.id, port: 'target' });
    graph.connect({ node: sketch.id, port: 'profile' }, { node: bore.id, port: 'profile' });

    // Rolled back to the bore's sketch, the bore is absent. The split is not
    // downstream of the sketch, and its back half was never read, so it is not
    // something that was only drawn for the bore: both halves are the model.
    expect(modes(graph, { rolledBackTo: sketch.id })).toMatchObject({
      'Split.front': 'model',
      'Split.back': 'model',
    });
  });

  it('is left out with the features it was read by, when every half was read', () => {
    const graph = setup();
    const { split: node } = split(graph);
    const sketch = graph.addNode('test.sketch', { label: 'Bore sketch' });
    const front = graph.addNode('test.bore', { label: 'Front bore' });
    const back = graph.addNode('test.bore', { label: 'Back bore' });
    graph.connect({ node, port: 'front' }, { node: front.id, port: 'target' });
    graph.connect({ node, port: 'back' }, { node: back.id, port: 'target' });
    graph.connect({ node: sketch.id, port: 'profile' }, { node: front.id, port: 'profile' });
    graph.connect({ node: sketch.id, port: 'profile' }, { node: back.id, port: 'profile' });

    // Both bores are absent and read every half, but the split was made
    // before the sketch the view is at, so it had happened: both halves are
    // the model, and the bores are outlined as what it becomes.
    expect(modes(graph, { rolledBackTo: sketch.id })).toEqual({
      Round: 'model',
      'Split.front': 'model',
      'Split.back': 'model',
      'Bore sketch': 'model',
      'Front bore': 'outline',
      'Back bore': 'outline',
    });
  });
});
