import { describe, expect, it } from 'vitest';
import { bodyKey } from './body.js';
import { bodiesOf, renameBody } from './bodies.js';
import { replaces } from './display.js';
import { Graph } from './graph.js';
import { PIECE_TYPE, addPieces, ensurePieces, piecesOf } from './pieces.js';
import { NodeRegistry } from './registry.js';
import { removeAndHeal } from './rewire.js';
import type { NodeDefinition } from './types.js';

const none = () => ({});

/** Stand-ins shaped like the real nodes: the same ports in the same order. */
const nodes: NodeDefinition[] = [
  {
    type: 'test.block',
    label: 'Block',
    category: 'Test',
    inputs: [],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    evaluate: none,
  },
  {
    type: 'test.move',
    label: 'Move',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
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
    type: PIECE_TYPE,
    label: 'Piece',
    category: 'Test',
    inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
    evaluate: none,
  },
];

function setup(): { graph: Graph; block: string; split: string } {
  const registry = new NodeRegistry();
  registry.registerAll(nodes);
  const graph = new Graph(registry);
  const block = graph.addNode('test.block').id;
  const split = graph.addNode('test.split').id;
  graph.connect({ node: block, port: 'solid' }, { node: split, port: 'solid' });
  return { graph, block, split };
}

const names = (graph: Graph) => bodiesOf(graph).map((entry) => entry.name);

describe('a piece for each body a split makes', () => {
  it('puts one after each half, named by its side', () => {
    const { graph, split } = setup();
    const made = addPieces(graph, split);
    expect(made).toHaveLength(2);
    const pieces = piecesOf(graph, split);
    expect(graph.getNode(pieces.get('front')!)?.label).toBe('Front');
    expect(graph.getNode(pieces.get('back')!)?.label).toBe('Back');
    expect(names(graph)).toEqual(['Front', 'Back']);
  });

  it('takes the names it is given', () => {
    const { graph, split } = setup();
    addPieces(graph, split, { front: 'Lid', back: ' ' });
    expect(names(graph)).toEqual(['Lid', 'Back']);
  });

  it('lists the pieces as the bodies, drawn from the pieces and not the split', () => {
    const { graph, split } = setup();
    addPieces(graph, split);
    const pieces = piecesOf(graph, split);
    expect(bodiesOf(graph).map((entry) => entry.body)).toEqual([
      bodyKey(pieces.get('front')!, 'solid'),
      bodyKey(pieces.get('back')!, 'solid'),
    ]);
  });

  it('keeps a piece’s name through a move, and the move on that piece alone', () => {
    const { graph, split } = setup();
    addPieces(graph, split, { front: 'Lid' });
    const lid = piecesOf(graph, split).get('front')!;
    const move = graph.addNode('test.move');
    graph.connect({ node: lid, port: 'solid' }, { node: move.id, port: 'solid' });

    expect(bodiesOf(graph)).toMatchObject([
      { name: 'Lid', body: bodyKey(move.id, 'solid'), origin: bodyKey(lid, 'solid') },
      { name: 'Back' },
    ]);
  });

  it('hides one piece without the other: each has an eye of its own', () => {
    const { graph, split } = setup();
    addPieces(graph, split);
    graph.setVisibility(piecesOf(graph, split).get('back')!, false);
    expect(bodiesOf(graph).map((entry) => entry.hidden)).toEqual([false, true]);
  });

  it('renames a piece, and an empty name hands it back to its side', () => {
    const { graph, split } = setup();
    addPieces(graph, split);
    const back = piecesOf(graph, split).get('back')!;
    renameBody(graph, bodyKey(back, 'solid'), 'Base');
    expect(names(graph)).toEqual(['Front', 'Base']);
    renameBody(graph, bodyKey(back, 'solid'), '');
    expect(names(graph)).toEqual(['Front', 'Back']);
  });

  it('moves what was reading a half onto its piece', () => {
    const { graph, split } = setup();
    const move = graph.addNode('test.move');
    graph.connect({ node: split, port: 'back' }, { node: move.id, port: 'solid' });
    addPieces(graph, split);
    const back = piecesOf(graph, split).get('back')!;
    expect(graph.incomingEdge(move.id, 'solid')?.from).toEqual({ node: back, port: 'solid' });
    // And the split's own outputs are replaced on screen by the pieces.
    expect(replaces(graph, back, 'solid')).toBe(true);
  });

  it('adds none where they are already there', () => {
    const { graph, split } = setup();
    addPieces(graph, split);
    expect(addPieces(graph, split)).toEqual([]);
    expect(graph.allNodes().filter((node) => node.type === PIECE_TYPE)).toHaveLength(2);
  });
});

describe('a split saved before pieces', () => {
  it('gains its pieces when opened, named as the split named its halves', () => {
    const { graph, split } = setup();
    graph.setInput(split, 'frontName', 'Lid');
    const move = graph.addNode('test.move');
    graph.connect({ node: split, port: 'front' }, { node: move.id, port: 'solid' });

    expect(ensurePieces(graph)).toBe(true);
    const lid = piecesOf(graph, split).get('front')!;
    expect(graph.getNode(lid)?.label).toBe('Lid');
    // One home for a name: the split no longer keeps it.
    expect(graph.inputValue(split, 'frontName')).toBe('');
    expect(graph.incomingEdge(move.id, 'solid')?.from.node).toBe(lid);
    expect(names(graph)).toEqual(['Lid', 'Back']);
  });

  it('hands a hidden split\u2019s hiding to both its pieces, and none to itself', () => {
    const { graph, split } = setup();
    graph.setVisibility(split, false);
    ensurePieces(graph);
    expect(graph.getNode(split)?.visible).toBeUndefined();
    expect([...piecesOf(graph, split).values()].map((piece) => graph.getNode(piece)?.visible)).toEqual([
      false,
      false,
    ]);
  });

  it('is left alone once it has them', () => {
    const { graph } = setup();
    ensurePieces(graph);
    expect(ensurePieces(graph)).toBe(false);
  });
});

describe('a piece taken out', () => {
  it('hands what read it the split’s half again', () => {
    const { graph, split } = setup();
    addPieces(graph, split);
    const front = piecesOf(graph, split).get('front')!;
    const move = graph.addNode('test.move');
    graph.connect({ node: front, port: 'solid' }, { node: move.id, port: 'solid' });
    removeAndHeal(graph, front);
    expect(graph.incomingEdge(move.id, 'solid')?.from).toEqual({ node: split, port: 'front' });
  });
});
