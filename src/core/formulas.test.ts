import { describe, expect, it } from 'vitest';
import { mathNodes } from '../nodes/math.js';
import { deleteOutcome } from '../ui/node-menu.js';
import { avatarSource, isAvatar } from './avatars.js';
import { Evaluator } from './evaluator.js';
import { addExpression, feedersOf, linkAllExpressions, renameNode, setFormula } from './formulas.js';
import { Graph } from './graph.js';
import { NodeRegistry } from './registry.js';
import type { NodeId } from './types.js';

function setup() {
  const registry = new NodeRegistry();
  registry.registerAll(mathNodes);
  const graph = new Graph(registry);
  const width = graph.addNode('math.number', { label: 'Width', inputs: { value: 94 } }).id;
  const clearance = graph.addNode('math.number', { label: 'Lid clearance', inputs: { value: 0.2 } }).id;
  const evaluator = new Evaluator(registry);
  const result = (id: NodeId) => {
    const out = evaluator.evaluate(graph).results.get(id);
    return out?.error ?? out?.outputs.result;
  };
  return { graph, width, clearance, result };
}

/** What feeds each of the expression's names: the parameter behind it, through its avatar. */
function feeding(graph: Graph, expression: NodeId): Record<string, NodeId | null> {
  const out: Record<string, NodeId | null> = {};
  for (const edge of graph.incomingEdges(expression)) {
    const from = edge.from.node;
    out[edge.to.port] = isAvatar(graph, from) ? avatarSource(graph, from) : from;
  }
  return out;
}

describe('expressions', () => {
  it('link the parameters a formula names, through avatars made for them', () => {
    const { graph, width, clearance, result } = setup();
    const lid = addExpression(graph, 'width + 2*lid_clearance');
    expect(feeding(graph, lid)).toEqual({ width, lid_clearance: clearance });
    expect(feedersOf(graph, lid)).toHaveLength(2);
    expect(result(lid)).toBeCloseTo(94.4, 12);

    graph.setInput(clearance, 'value', 0.15);
    expect(result(lid)).toBeCloseTo(94.3, 12);
  });

  it('leave a name that is no parameter open, to be wired from anything that puts out a number', () => {
    const { graph, result } = setup();
    const lid = addExpression(graph, 'width + depth');
    expect(result(lid)).toMatch(/Nothing is linked to "depth"/);
    const depth = graph.addNode('math.number', { inputs: { value: 6 } }).id;
    graph.connect({ node: depth, port: 'result' }, { node: lid, port: 'depth' });
    expect(result(lid)).toBe(100);
  });

  it('link a name once a parameter of that name exists', () => {
    const { graph, result } = setup();
    const lid = addExpression(graph, 'width + wall');
    const wall = graph.addNode('math.number', { inputs: { value: 2 } }).id;
    expect(renameNode(graph, wall, 'Wall')).toBeNull();
    expect(feeding(graph, lid).wall).toBe(wall);
    expect(result(lid)).toBe(96);
  });

  it('drop the ports, wires and feeders of names a new formula no longer reads', () => {
    const { graph, width, result } = setup();
    const lid = addExpression(graph, 'width + 2*lid_clearance');
    const before = graph.allNodes().length;
    setFormula(graph, lid, 'width / 2');
    expect(graph.schemaOf(lid).inputs.map((port) => port.id)).toEqual(['formula', 'width']);
    expect(feeding(graph, lid)).toEqual({ width });
    expect(graph.allNodes()).toHaveLength(before - 1);
    expect(result(lid)).toBe(47);
  });

  it('follow a parameter that is renamed, rewriting the formula and keeping the wire', () => {
    const { graph, clearance, result } = setup();
    const lid = addExpression(graph, 'width + 2*lid_clearance + lid_clearance');
    expect(renameNode(graph, clearance, 'Gap')).toBeNull();
    expect(graph.inputValue(lid, 'formula')).toBe('width + 2*gap + gap');
    expect(feeding(graph, lid).gap).toBe(clearance);
    expect(result(lid)).toBeCloseTo(94.6, 12);
  });

  it('refuse a parameter name a formula could not tell from another', () => {
    const { graph, clearance } = setup();
    expect(renameNode(graph, clearance, 'WIDTH')).toMatch(/already calls Width/);
    expect(renameNode(graph, clearance, 'pi')).toMatch(/formulas already use/);
    expect(graph.getNode(clearance)?.label).toBe('Lid clearance');
  });

  it('count among what deleting a parameter costs, and then say what is missing', () => {
    const { graph, width, result } = setup();
    const lid = addExpression(graph, 'width + 1');
    expect(deleteOutcome(graph, width).stranded).toBeGreaterThan(0);
    // As the editor deletes a parameter: its avatars go with it.
    for (const avatar of feedersOf(graph, lid)) graph.removeNode(avatar);
    graph.removeNode(width);
    expect(result(lid)).toMatch(/Nothing is linked to "width"/);
  });

  it('are left as they are when a document is loaded: linking happens when a formula is written', () => {
    const { graph } = setup();
    const lid = addExpression(graph, 'width');
    const saved = graph.toJSON();
    graph.restore(saved);
    expect(linkAllExpressions(graph)).toBe(0);
    expect(graph.incomingEdges(lid)).toHaveLength(1);
  });
});
