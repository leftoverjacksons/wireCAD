import { describe, expect, it } from 'vitest';
import { DEFAULT_COLOUR, colourOf, givenColourOf, normaliseColour, setBodyColour } from './appearance.js';
import { bodyKey } from './body.js';
import { Evaluator } from './evaluator.js';
import { Graph } from './graph.js';
import { PIECE_TYPE, addPieces } from './pieces.js';
import { NodeRegistry } from './registry.js';
import type { NodeDefinition } from './types.js';

const none = () => ({});

/** Stand-ins shaped like the real nodes: the same ports in the same order. */
const nodes: NodeDefinition[] = [
  {
    type: 'test.extrude',
    label: 'Extrude',
    category: 'Test',
    inputs: [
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
    type: 'test.split',
    label: 'Split Body',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [
      { id: 'front', label: 'Front', type: 'geometry' },
      { id: 'back', label: 'Back', type: 'geometry' },
    ],
    evaluate: none,
  },
  {
    type: PIECE_TYPE,
    label: 'Piece',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    evaluate: none,
  },
];

function setup(): { graph: Graph; registry: NodeRegistry } {
  const registry = new NodeRegistry();
  registry.registerAll(nodes);
  return { graph: new Graph(registry), registry };
}

/** Block → Round, one body carried through a feature. */
function chain(graph: Graph) {
  const block = graph.addNode('test.extrude', { label: 'Block' }).id;
  const round = graph.addNode('test.fillet', { label: 'Round' }).id;
  graph.connect({ node: block, port: 'solid' }, { node: round, port: 'solid' });
  return { block, round };
}

describe('a body’s colour', () => {
  it('is the default until one is given', () => {
    const { graph } = setup();
    const { round } = chain(graph);

    expect(givenColourOf(graph, bodyKey(round, 'result'))).toBeNull();
    expect(colourOf(graph, bodyKey(round, 'result'))).toBe(DEFAULT_COLOUR);
  });

  it('is kept where the body was born and holds through what modifies it', () => {
    const { graph } = setup();
    const { block, round } = chain(graph);
    setBodyColour(graph, bodyKey(block, 'solid'), '#3366FF');

    expect(graph.requireNode(block).appearance).toEqual({ colour: '#3366ff' });
    expect(colourOf(graph, bodyKey(round, 'result'))).toBe('#3366ff');
    // The body as it stood before the fillet, as a ghost or rolled back to.
    expect(colourOf(graph, bodyKey(block, 'solid'))).toBe('#3366ff');
  });

  it('gives both halves of a split the colour of what was cut, until one is told otherwise', () => {
    const { graph } = setup();
    const { block, round } = chain(graph);
    const split = graph.addNode('test.split').id;
    graph.connect({ node: round, port: 'result' }, { node: split, port: 'solid' });
    const pieces = addPieces(graph, split);
    const [front, back] = pieces as [string, string];
    setBodyColour(graph, bodyKey(block, 'solid'), '#ff0000');

    expect(colourOf(graph, bodyKey(front, 'solid'))).toBe('#ff0000');
    expect(colourOf(graph, bodyKey(back, 'solid'))).toBe('#ff0000');

    setBodyColour(graph, bodyKey(back, 'solid'), '#00ff00');
    expect(colourOf(graph, bodyKey(front, 'solid'))).toBe('#ff0000');
    expect(colourOf(graph, bodyKey(back, 'solid'))).toBe('#00ff00');

    // Handed back, the half takes the cut body's colour again, not the default.
    setBodyColour(graph, bodyKey(back, 'solid'), undefined);
    expect(colourOf(graph, bodyKey(back, 'solid'))).toBe('#ff0000');
  });

  it('starts afresh for a new body, whatever it was pointed at', () => {
    const { graph } = setup();
    const { block } = chain(graph);
    setBodyColour(graph, bodyKey(block, 'solid'), '#ff0000');
    const other = graph.addNode('test.extrude').id;
    graph.connect({ node: block, port: 'solid' }, { node: other, port: 'target' });

    expect(colourOf(graph, bodyKey(other, 'solid'))).toBe(DEFAULT_COLOUR);
  });

  it('refuses what is not a colour', () => {
    const { graph } = setup();
    const { block } = chain(graph);

    expect(normaliseColour('#ABCDEF')).toBe('#abcdef');
    expect(normaliseColour('red')).toBeNull();
    expect(() => setBodyColour(graph, bodyKey(block, 'solid'), 'red')).toThrow();
  });

  it('is saved with the document and read back', () => {
    const { graph, registry } = setup();
    const { block, round } = chain(graph);
    setBodyColour(graph, bodyKey(block, 'solid'), '#123456');

    const again = Graph.fromJSON(registry, JSON.parse(JSON.stringify(graph.toJSON())));
    expect(colourOf(again, bodyKey(round, 'result'))).toBe('#123456');
  });

  it('rebuilds nothing when changed', () => {
    const { graph, registry } = setup();
    const { block } = chain(graph);
    const evaluator = new Evaluator(registry);
    evaluator.evaluate(graph);
    setBodyColour(graph, bodyKey(block, 'solid'), '#123456');
    const after = evaluator.evaluate(graph);

    expect(after.stats.evaluated).toBe(0);
    expect(after.stats.cached).toBe(2);
  });
});
