import { describe, expect, it } from 'vitest';
import { Graph } from './graph.js';
import {
  describeList,
  expandList,
  expandedList,
  foldAllLists,
  foldList,
  foldRefusal,
  listRefs,
  setListRefs,
} from './lists.js';
import { NodeRegistry } from './registry.js';
import { edgeSchemas } from '../nodes/edges.js';
import { filletSchema, shellSchema } from '../nodes/modify.js';
import type { NodeDefinition, NodeSchema } from './types.js';

const none = () => ({});
const withNoEvaluate = (schema: NodeSchema): NodeDefinition => ({ ...schema, evaluate: none });

function setup(): Graph {
  const registry = new NodeRegistry();
  registry.registerAll([...edgeSchemas, filletSchema, shellSchema].map(withNoEvaluate));
  return new Graph(registry);
}

/** Two edges' worth of references: seven numbers each. */
const TWO_EDGES = [0.5, 0, 1, 1, 0, 0, 60, 1, 0.5, 1, 0, 1, 0, 40];

describe('a fillet’s edges, kept on the fillet', () => {
  it('counts what it holds, and reads it', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: TWO_EDGES } });
    expect(describeList(graph, fillet.id, 'edges')).toBe('2 edges');
    expect(listRefs(graph, fillet.id, 'edges')).toEqual(TWO_EDGES);
  });

  it('keeps the names of named edges through coming out and folding back, and counts each edge once', () => {
    const graph = setup();
    const named = ['{back|top}', ...TWO_EDGES.slice(0, 7), ...TWO_EDGES.slice(7)];
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: named } });
    expect(describeList(graph, fillet.id, 'edges')).toBe('2 edges');
    const out = expandList(graph, fillet.id, 'edges')!;
    expect(graph.getNode(out)?.label).toBe('2 edges');
    expect(listRefs(graph, fillet.id, 'edges')).toEqual(named);
    expect(foldList(graph, fillet.id, 'edges')).toBe(true);
    expect(listRefs(graph, fillet.id, 'edges')).toEqual(named);
  });

  it('comes out as an Edge Selection wired in, holding the same edges', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: TWO_EDGES } });
    const out = expandList(graph, fillet.id, 'edges')!;
    expect(graph.getNode(out)?.type).toBe('edge.selection');
    expect(expandedList(graph, fillet.id, 'edges')).toBe(out);
    expect(listRefs(graph, fillet.id, 'edges')).toEqual(TWO_EDGES);
    expect(describeList(graph, fillet.id, 'edges')).toBe('2 edges');
  });

  it('folds back with whatever the node was changed to, and the node goes', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: TWO_EDGES } });
    const out = expandList(graph, fillet.id, 'edges')!;
    graph.setInput(out, 'refs', TWO_EDGES.slice(0, 7));
    expect(foldList(graph, fillet.id, 'edges')).toBe(true);
    expect(graph.getNode(out)).toBeUndefined();
    expect(graph.inputValue(fillet.id, 'edges')).toEqual(TWO_EDGES.slice(0, 7));
    expect(describeList(graph, fillet.id, 'edges')).toBe('1 edge');
  });

  it('will not fold a list something else reads too, and says so', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: TWO_EDGES } });
    const out = expandList(graph, fillet.id, 'edges')!;
    const other = graph.addNode('solid.fillet');
    graph.connect({ node: out, port: 'edges' }, { node: other.id, port: 'edges' });
    expect(foldRefusal(graph, fillet.id, 'edges')).toMatch(/feeds 1 other input/);
    expect(foldList(graph, fillet.id, 'edges')).toBe(false);
    expect(graph.getNode(out)).toBeDefined();
  });

  it('folds in, when a document is opened, the Edge Selection every fillet used to come with', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet');
    const selection = graph.addNode('edge.selection', { inputs: { refs: TWO_EDGES } });
    graph.connect({ node: selection.id, port: 'edges' }, { node: fillet.id, port: 'edges' });
    expect(foldAllLists(graph)).toBe(1);
    expect(graph.allNodes().map((node) => node.type)).toEqual(['solid.fillet']);
    expect(graph.inputValue(fillet.id, 'edges')).toEqual(TWO_EDGES);
  });
});

describe('a shell’s open faces, kept on the shell', () => {
  it('counts its first face and any more', () => {
    const graph = setup();
    const shell = graph.addNode('solid.shell', {
      inputs: { nx: 0, ny: 0, nz: 1, rank: 0, faces: [1, 0, 0, 0] },
    });
    expect(describeList(graph, shell.id, 'open')).toBe('2 faces');
    expect(listRefs(graph, shell.id, 'open')).toEqual([0, 0, 1, 0, 1, 0, 0, 0]);
  });

  it('comes out as a Face Selection and folds back into its own numbers', () => {
    const graph = setup();
    const shell = graph.addNode('solid.shell', { inputs: { nx: 0, ny: 0, nz: 1, rank: 0 } });
    const out = expandList(graph, shell.id, 'open')!;
    expect(graph.getNode(out)?.type).toBe('face.selection');
    graph.setInput(out, 'refs', [0, -1, 0, 0, 0, 0, 1, 0]);
    expect(foldList(graph, shell.id, 'open')).toBe(true);
    expect([
      graph.inputValue(shell.id, 'nx'),
      graph.inputValue(shell.id, 'ny'),
      graph.inputValue(shell.id, 'nz'),
      graph.inputValue(shell.id, 'rank'),
      graph.inputValue(shell.id, 'faces'),
    ]).toEqual([0, -1, 0, 0, [0, 0, 1, 0]]);
  });

  it('shows its four numbers as one row, not four', () => {
    const shown = shellSchema.inputs.filter((port) => port.hidden !== true).map((port) => port.id);
    expect(shown).toEqual(['solid', 'thickness', 'open']);
  });
});

describe('a list changed from a dialog', () => {
  const ONE_EDGE = TWO_EDGES.slice(0, 7);

  it('is written to the feature while it is folded', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: TWO_EDGES } });
    setListRefs(graph, fillet.id, 'edges', ONE_EDGE);
    expect(listRefs(graph, fillet.id, 'edges')).toEqual(ONE_EDGE);
  });

  it('is written to its node while it is out, so the node and the feature agree', () => {
    const graph = setup();
    const fillet = graph.addNode('solid.fillet', { inputs: { edges: TWO_EDGES } });
    const out = expandList(graph, fillet.id, 'edges')!;
    setListRefs(graph, fillet.id, 'edges', ONE_EDGE);
    expect(graph.inputValue(out, 'refs')).toEqual(ONE_EDGE);
    expect(listRefs(graph, fillet.id, 'edges')).toEqual(ONE_EDGE);
  });

  it('of a shell’s faces, keeps the first in its own four inputs and the rest after', () => {
    const graph = setup();
    const shell = graph.addNode('solid.shell', {});
    setListRefs(graph, shell.id, 'open', [0, 0, 1, 0, 1, 0, 0, 2]);
    expect(listRefs(graph, shell.id, 'open')).toEqual([0, 0, 1, 0, 1, 0, 0, 2]);
    expect(graph.inputValue(shell.id, 'faces')).toEqual([1, 0, 0, 2]);
  });
});
