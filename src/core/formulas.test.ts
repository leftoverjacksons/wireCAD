import { describe, expect, it } from 'vitest';
import { mathNodes } from '../nodes/math.js';
import { deleteOutcome } from '../ui/node-menu.js';
import { avatarName, avatarReading, avatarSource, isAvatar, makeAvatar } from './avatars.js';
import { Evaluator } from './evaluator.js';
import { addExpression, feedersOf, linkAllExpressions, renameNode, setFormula, valueOf } from './formulas.js';
import { Graph } from './graph.js';
import { boundaryOf } from './groups.js';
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

  it('read a labelled expression by name, as a derived value worked out once', () => {
    const { graph, width, result } = setup();
    const tray = addExpression(graph, 'width + 4', { label: 'Tray width' });
    const lid = addExpression(graph, 'tray_width + 2*lid_clearance');
    expect(feeding(graph, lid).tray_width).toBe(tray);
    expect(result(lid)).toBeCloseTo(98.4, 9);
    graph.setInput(width, 'value', 100);
    expect(result(lid)).toBeCloseTo(104.4, 9);
  });

  it('leave a name open rather than link an expression to itself or to what reads it', () => {
    const { graph, result } = setup();
    const a = addExpression(graph, 'width + 1', { label: 'A' });
    const b = addExpression(graph, 'a * 2', { label: 'B' });
    expect(feeding(graph, b).a).toBe(a);
    // A now asks for B, which reads A: linking it would be a loop.
    setFormula(graph, a, 'b + 1');
    expect(graph.incomingEdge(a, 'b')).toBeUndefined();
    expect(String(result(a))).toMatch(/Nothing is linked to "b"/);
    const self = addExpression(graph, 'c + 1', { label: 'C' });
    expect(graph.incomingEdge(self, 'c')).toBeUndefined();
  });

  it('rename a derived value in the formulas that read it, and refuse a name a parameter has', () => {
    const { graph, result } = setup();
    const tray = addExpression(graph, 'width + 4', { label: 'Tray width' });
    const lid = addExpression(graph, 'tray_width + 1');
    expect(renameNode(graph, tray, 'Outer width')).toBeNull();
    expect(graph.inputValue(lid, 'formula')).toBe('outer_width + 1');
    expect(feeding(graph, lid).outer_width).toBe(tray);
    expect(result(lid)).toBe(99);
    expect(renameNode(graph, tray, 'Width')).toMatch(/already calls Width/);
  });

  it('work out what an avatar of an expression shows, without a solve', () => {
    const { graph } = setup();
    const tray = addExpression(graph, 'width + 2*lid_clearance', { label: 'Lid width' });
    const shown = makeAvatar(graph, tray, { x: 0, y: 0 });
    expect(avatarName(graph, shown)).toBe('Lid width');
    expect(avatarReading(graph, shown, valueOf)).toBe('94.4');
    expect(valueOf(graph, tray)).toBeCloseTo(94.4, 12);
    // A name nothing answers is something only wiring could settle.
    setFormula(graph, tray, 'width + k');
    expect(avatarReading(graph, shown, valueOf)).toBe('wired');
  });

  it('work out a value read along two paths, not give up on the second', () => {
    const { graph } = setup();
    addExpression(graph, 'width + 4', { label: 'Tray width' });
    // Width is read directly and through Tray width.
    const lid = addExpression(graph, 'tray_width + width', { label: 'Lid width' });
    expect(valueOf(graph, lid)).toBe(192);
  });

  it('give a rolled-up box no ports for the avatar links that cross it', () => {
    const { graph, width, clearance } = setup();
    const derived = addExpression(graph, 'width + 2*lid_clearance', { label: 'Lid width' });
    const shown = makeAvatar(graph, derived, { x: 0, y: 0 });
    const sum = graph.addNode('math.divide', {});
    graph.connect({ node: shown, port: 'result' }, { node: sum.id, port: 'a' });
    const params = graph.addGroup([width, clearance], { label: 'Parameters' });
    const box = graph.addGroup([derived, ...feedersOf(graph, derived)], { label: 'Derived' });
    // Read only through avatars: nothing the person could wire to or from.
    expect(boundaryOf(graph, params)).toEqual({ inputs: [], outputs: [] });
    expect(boundaryOf(graph, box)).toEqual({ inputs: [], outputs: [] });
  });
});
