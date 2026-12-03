import { describe, expect, it } from 'vitest';
import { Graph, affectsEvaluation } from './graph.js';
import { boundaryOf, canGroup, canLeaveGroup, expandGroup, groupDisplay, groupName, isRolledUp, makeGroup, planGroup } from './groups.js';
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

describe('taking one node out of its group', () => {
  it('lets the node at the start of the chain go, and keeps the rest grouped', () => {
    const g = chain();
    const group = g.addGroup(['b', 'c', 'd']);
    expect(canLeaveGroup(g, 'b')).toBeNull();
    g.leaveGroup('b');
    expect(g.groupOf('b')).toBeUndefined();
    expect(g.nodesIn(group.id).sort()).toEqual(['c', 'd']);
  });

  it('lets the node at the end go too', () => {
    const g = chain();
    g.addGroup(['b', 'c', 'd']);
    expect(canLeaveGroup(g, 'd')).toBeNull();
  });

  it('refuses one in the middle, whose wires would leave the group and come back', () => {
    const g = chain();
    g.addGroup(['b', 'c', 'd']);
    expect(canLeaveGroup(g, 'c')).toMatch(/between other nodes/);
  });

  it('puts it in the group around, not loose, when there is one', () => {
    const g = chain();
    const outer = g.addGroup(['a', 'b', 'c', 'd']);
    const inner = g.addGroup(['c', 'd'], { parent: outer.id });
    g.leaveGroup('c');
    expect(g.groupOf('c')?.id).toBe(outer.id);
    expect(g.nodesIn(inner.id)).toEqual(['d']);
  });

  it('lets go of a group its last node leaves', () => {
    const g = chain();
    const group = g.addGroup(['b']);
    g.leaveGroup('b');
    expect(g.getGroup(group.id)).toBeUndefined();
  });
});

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

/** a → b → c → d → e. */
function longChain(): Graph {
  const g = chain();
  g.addNode('step', { id: 'e' });
  g.connect({ node: 'd', port: 'out' }, { node: 'e', port: 'in' });
  return g;
}

function plan(g: Graph, ids: string[]) {
  const made = planGroup(g, ids);
  if (typeof made === 'string') throw new Error(made);
  return made;
}

describe('groups inside groups', () => {
  it('gathers two whole groups into one, rather than breaking them up', () => {
    const g = longChain();
    const first = g.addGroup(['a', 'b']);
    const second = g.addGroup(['c', 'd']);
    const outer = makeGroup(g, plan(g, ['a', 'b', 'c', 'd']));
    expect(g.getGroup(first.id)!.parent).toBe(outer.id);
    expect(g.getGroup(second.id)!.parent).toBe(outer.id);
    expect(outer.members).toEqual([]);
    expect(g.nodesIn(outer.id).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('gathers a whole group and a loose node together', () => {
    const g = longChain();
    const inner = g.addGroup(['b', 'c']);
    const outer = makeGroup(g, plan(g, ['b', 'c', 'd']));
    expect(g.getGroup(inner.id)!.parent).toBe(outer.id);
    expect(outer.members).toEqual(['d']);
  });

  it('makes a group inside the group its nodes are in', () => {
    const g = longChain();
    const outer = g.addGroup(['b', 'c', 'd']);
    const inner = makeGroup(g, plan(g, ['b', 'c']));
    expect(inner.parent).toBe(outer.id);
    expect(g.getGroup(outer.id)!.members).toEqual(['d']);
    expect(g.nodesIn(outer.id).sort()).toEqual(['b', 'c', 'd']);
  });

  it('refuses to gather things from two levels at once', () => {
    const g = longChain();
    g.addGroup(['b', 'c', 'd'], { label: 'Body' });
    expect(canGroup(g, ['a', 'b'])).toMatch(/in Body and some are not/);
  });

  it('numbers a group that would share its name with another', () => {
    const g = longChain();
    const inner = g.addGroup(['d', 'e']);
    const outer = g.addGroup(['c'], { adopt: [inner.id] });
    expect(groupName(g, inner)).toBe('Step group');
    expect(groupName(g, outer)).toBe('Step group 2');
  });

  it('says a group on its own is a group already', () => {
    const g = longChain();
    g.addGroup(['b', 'c']);
    expect(canGroup(g, ['b', 'c'])).toMatch(/one group already/);
  });

  it('hands what was in a group to the group around it when it is let go', () => {
    const g = longChain();
    const outer = g.addGroup(['b', 'c', 'd']);
    const inner = makeGroup(g, plan(g, ['b', 'c']));
    g.removeGroup(inner.id);
    expect(g.getGroup(outer.id)!.members.sort()).toEqual(['b', 'c', 'd']);
  });

  it('takes away a group left with nothing in it, and the one around it if that is empty too', () => {
    const g = longChain();
    const inner = g.addGroup(['b', 'c']);
    const outer = g.addGroup([], { adopt: [inner.id] });
    g.removeNode('b');
    g.removeNode('c');
    expect(g.getGroup(inner.id)).toBeUndefined();
    expect(g.getGroup(outer.id)).toBeUndefined();
  });

  it('is saved with its nesting, and drops a nesting that goes round in a circle', () => {
    const g = longChain();
    const inner = g.addGroup(['b', 'c']);
    const outer = g.addGroup(['d'], { adopt: [inner.id] });
    const data = JSON.parse(JSON.stringify(g.toJSON()));
    const reopened = graph();
    reopened.restore(data);
    expect(reopened.getGroup(inner.id)!.parent).toBe(outer.id);

    // A hand-edited file where each group is inside the other.
    data.groups.find((group: { id: string }) => group.id === outer.id).parent = inner.id;
    const broken = graph();
    broken.restore(data);
    const parents = broken.allGroups().map((group) => group.parent);
    expect(parents.filter((parent) => parent !== undefined).length).toBeLessThan(2);
  });

  it('hides a group inside a rolled-up one, and shows its ports on the outer box', () => {
    const g = longChain();
    const inner = g.addGroup(['b', 'c']);
    const outer = g.addGroup(['d'], { adopt: [inner.id] });
    g.setGroupCollapsed(outer.id, true);
    const display = groupDisplay(g);
    expect(display.get(outer.id)).toBe('box');
    expect(display.get(inner.id)).toBe('inside');
    const boundary = boundaryOf(g, g.getGroup(outer.id)!);
    expect(boundary.inputs.map((port) => port.node)).toEqual(['b']);
    expect(boundary.outputs.map((port) => port.node)).toEqual(['d']);
  });

  it('lets loose a group that a wire leaves and comes back into', () => {
    const g = graph();
    g.addNode('source', { id: 'a' });
    g.addNode('step', { id: 'b' });
    g.addNode('join', { id: 'j' });
    g.connect({ node: 'a', port: 'out' }, { node: 'b', port: 'in' });
    g.connect({ node: 'a', port: 'out' }, { node: 'j', port: 'a' });
    const group = g.addGroup(['a', 'j']);
    expect(groupDisplay(g).get(group.id)).toBe('open');
    g.connect({ node: 'b', port: 'out' }, { node: 'j', port: 'b' });
    expect(groupDisplay(g).get(group.id)).toBe('loose');
    expect(isRolledUp(g, group)).toBe(false);
  });

  it('carries the groups inside along when it unfolds', () => {
    const g = longChain();
    const inner = g.addGroup(['b', 'c'], { position: { x: 0, y: 0 } });
    const outer = g.addGroup(['d'], { adopt: [inner.id] });
    g.setGroupCollapsed(outer.id, true);
    g.setGroupPosition(outer.id, { x: 1000, y: 0 });
    const before = { ...g.getGroup(inner.id)!.position };
    const dx = 1000 - Math.min(...['b', 'c', 'd'].map((id) => g.getNode(id)!.position.x));
    expandGroup(g, outer.id);
    expect(g.getGroup(inner.id)!.position.x).toBe(before.x + dx);
  });
});
