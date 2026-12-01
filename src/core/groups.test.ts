import { describe, expect, it } from 'vitest';
import { Graph, affectsEvaluation } from './graph.js';
import { boundaryOf, canGroup, expandGroup, groupName, isRolledUp } from './groups.js';
import { History } from './history.js';
import { NodeRegistry } from './registry.js';
import type { NodeSchema } from './types.js';

const source: NodeSchema = {
  type: 'source',
  label: 'Source',
  category: 'Test',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', type: 'geometry' }],
};
const step: NodeSchema = {
  type: 'step',
  label: 'Step',
  category: 'Test',
  inputs: [
    { id: 'in', label: 'In', type: 'geometry' },
    { id: 'size', label: 'Size', type: 'number', default: 1 },
  ],
  outputs: [
    { id: 'out', label: 'Out', type: 'geometry' },
    { id: 'sizeOut', label: 'Size', type: 'number', echoes: 'size' },
  ],
};
const join: NodeSchema = {
  type: 'join',
  label: 'Join',
  category: 'Test',
  inputs: [
    { id: 'a', label: 'A', type: 'geometry' },
    { id: 'b', label: 'B', type: 'geometry' },
  ],
  outputs: [{ id: 'out', label: 'Out', type: 'geometry' }],
};

function graph(): Graph {
  const registry = new NodeRegistry<NodeSchema>();
  registry.registerAll([source, step, join]);
  return new Graph(registry);
}

/** a → b → c → d, a straight chain. */
function chain(): Graph {
  const g = graph();
  g.addNode('source', { id: 'a' });
  for (const [from, to] of [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'd'],
  ] as const) {
    g.addNode('step', { id: to });
    g.connect({ node: from, port: 'out' }, { node: to, port: 'in' });
  }
  return g;
}

describe('grouping nodes', () => {
  it('groups a stretch of a chain', () => {
    const g = chain();
    expect(canGroup(g, ['b', 'c'])).toBeNull();
  });

  it('refuses a set with a node wired between them, and names it', () => {
    const g = chain();
    expect(canGroup(g, ['b', 'd'])).toMatch(/^Step is wired between them/);
    g.setLabel('c', 'Fillet');
    expect(canGroup(g, ['b', 'd'])).toMatch(/^Fillet is wired between them/);
  });

  it('asks for a second node rather than grouping one', () => {
    const g = chain();
    expect(canGroup(g, ['b'])).toMatch(/another node/);
  });

  it('takes a node out of the group it was in when it joins another', () => {
    const g = chain();
    const first = g.addGroup(['a', 'b']);
    g.addGroup(['b', 'c']);
    expect(g.getGroup(first.id)!.members).toEqual(['a']);
    expect(g.groupOf('b')).not.toBe(first);
  });

  it('lets go of a group once its last node is deleted', () => {
    const g = chain();
    const group = g.addGroup(['b', 'c']);
    g.removeNode('b');
    expect(g.getGroup(group.id)!.members).toEqual(['c']);
    g.removeNode('c');
    expect(g.getGroup(group.id)).toBeUndefined();
  });

  it('never changes what is evaluated', () => {
    const g = chain();
    const changes: Parameters<typeof affectsEvaluation>[0][] = [];
    g.subscribe((change) => changes.push(change));
    const group = g.addGroup(['b', 'c']);
    g.setGroupCollapsed(group.id, true);
    g.setGroupPosition(group.id, { x: 5, y: 5 });
    g.setGroupLabel(group.id, 'Bracket');
    g.removeGroup(group.id);
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.filter(affectsEvaluation)).toEqual([]);
  });

  it('is saved with the document, and comes back from it', () => {
    const g = chain();
    const group = g.addGroup(['b', 'c'], { label: 'Bracket' });
    g.setGroupCollapsed(group.id, true);
    const reopened = graph();
    reopened.restore(JSON.parse(JSON.stringify(g.toJSON())));
    const back = reopened.getGroup(group.id)!;
    expect(back.members).toEqual(['b', 'c']);
    expect(back.label).toBe('Bracket');
    expect(back.collapsed).toBe(true);
    // The id counter carries on past the group's, so the next one is new.
    expect(reopened.addGroup(['a']).id).not.toBe(group.id);
  });

  it('opens a document saved before groups existed', () => {
    const g = chain();
    const { groups: _none, ...old } = g.toJSON();
    const reopened = graph();
    reopened.restore(old);
    expect(reopened.allGroups()).toEqual([]);
  });

  it('keeps the rest of a group when a document arrives without some of its nodes', () => {
    const g = chain();
    g.addGroup(['b', 'c']);
    const data = g.toJSON();
    const partial = Graph.fromJSON(g.registry, {
      ...data,
      nodes: data.nodes.filter((node) => node.id !== 'c'),
      edges: data.edges.filter((edge) => edge.from.node !== 'c' && edge.to.node !== 'c'),
    });
    expect(partial.allGroups()[0]!.members).toEqual(['b']);
  });

  it('is undone and redone with everything else', () => {
    const g = chain();
    const history = new History(g);
    history.capture();
    const group = g.addGroup(['b', 'c']);
    history.capture();
    g.setGroupCollapsed(group.id, true);

    history.undo();
    expect(g.getGroup(group.id)!.collapsed).toBeUndefined();
    history.undo();
    expect(g.allGroups()).toEqual([]);
    history.redo();
    history.redo();
    expect(g.getGroup(group.id)!.collapsed).toBe(true);
  });
});

describe('a rolled-up group', () => {
  it('shows the wires that cross it, and the result nothing reads yet', () => {
    const g = chain();
    const group = g.addGroup(['c', 'd']);
    const boundary = boundaryOf(g, group);
    expect(boundary.inputs.map((port) => `${port.node}.${port.port}`)).toEqual(['c.in']);
    // d is the end of the chain: its result is what the group is for. Its
    // echoed dimension is not offered; that is the node's own detail.
    expect(boundary.outputs.map((port) => `${port.node}.${port.port}`)).toEqual(['d.out']);
  });

  it('shows a member output read from outside, not the wires inside', () => {
    const g = chain();
    const group = g.addGroup(['a', 'b']);
    const boundary = boundaryOf(g, group);
    expect(boundary.inputs).toEqual([]);
    expect(boundary.outputs.map((port) => `${port.node}.${port.port}`)).toEqual(['b.out']);
  });

  it('names a port by its member, since two members may both have an Out', () => {
    const g = chain();
    g.setLabel('b', 'Extrude');
    const group = g.addGroup(['a', 'b']);
    expect(boundaryOf(g, group).outputs[0]!.label).toBe('Extrude · Out');
  });

  it('is named after what it ends in until it is named', () => {
    const g = chain();
    g.setLabel('c', 'Fillet');
    const group = g.addGroup(['b', 'c']);
    expect(groupName(g, group)).toBe('Fillet group');
    g.setGroupLabel(group.id, 'Bracket');
    expect(groupName(g, g.getGroup(group.id)!)).toBe('Bracket');
  });

  it('stops being one box once a wire runs out of it and back in', () => {
    const g = graph();
    g.addNode('source', { id: 'a' });
    g.addNode('step', { id: 'b' });
    g.addNode('join', { id: 'j' });
    g.connect({ node: 'a', port: 'out' }, { node: 'b', port: 'in' });
    g.connect({ node: 'a', port: 'out' }, { node: 'j', port: 'a' });
    const group = g.addGroup(['a', 'j']);
    g.setGroupCollapsed(group.id, true);
    expect(isRolledUp(g, group)).toBe(true);
    // b now sits between two members: the box would read its own output.
    g.connect({ node: 'b', port: 'out' }, { node: 'j', port: 'b' });
    expect(isRolledUp(g, group)).toBe(false);
  });

  it('unfolds where its box was', () => {
    const g = chain();
    g.setPosition('b', { x: 100, y: 50 });
    g.setPosition('c', { x: 420, y: 80 });
    const group = g.addGroup(['b', 'c']);
    g.setGroupCollapsed(group.id, true);
    g.setGroupPosition(group.id, { x: 1000, y: 500 });
    expandGroup(g, group.id);
    expect(g.getNode('b')!.position).toEqual({ x: 1000, y: 500 });
    expect(g.getNode('c')!.position).toEqual({ x: 1320, y: 530 });
    expect(g.getGroup(group.id)!.collapsed).toBeUndefined();
  });
});
