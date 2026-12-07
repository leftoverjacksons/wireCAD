import { describe, expect, it } from 'vitest';
import { mathNodes } from '../nodes/math.js';
import { deleteOutcome, nodeMenu } from '../ui/node-menu.js';
import { avatarName, avatarReading, avatarRoot, avatarsOf, makeAvatar } from './avatars.js';
import { Evaluator } from './evaluator.js';
import { Graph } from './graph.js';
import { NodeRegistry } from './registry.js';

function setup() {
  const registry = new NodeRegistry();
  registry.registerAll(mathNodes);
  const graph = new Graph(registry);
  const wall = graph.addNode('math.number', { label: 'Wall', inputs: { value: 3 } });
  return { graph, evaluator: new Evaluator(registry), wall: wall.id };
}

const menuState = { editable: false, shown: false };

describe('avatars', () => {
  it('hand on the value of the parameter they show', () => {
    const { graph, evaluator, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 400, y: 0 });
    const doubled = graph.addNode('math.multiply', { inputs: { b: 2 } });
    graph.connect({ node: avatar, port: 'result' }, { node: doubled.id, port: 'a' });

    expect(evaluator.evaluate(graph).results.get(doubled.id)?.outputs.result).toBe(6);
    graph.setInput(wall, 'value', 5);
    expect(evaluator.evaluate(graph).results.get(doubled.id)?.outputs.result).toBe(10);
  });

  it('go by their parameter’s name and show its value', () => {
    const { graph, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 0, y: 0 });
    expect(avatarName(graph, avatar)).toBe('Wall');
    expect(avatarReading(graph, avatar)).toBe('3');
    graph.setLabel(wall, 'Wall thickness');
    expect(avatarName(graph, avatar)).toBe('Wall thickness');
  });

  it('made from an avatar, show the same parameter rather than chaining', () => {
    const { graph, wall } = setup();
    const first = makeAvatar(graph, wall, { x: 0, y: 0 });
    const second = makeAvatar(graph, first, { x: 0, y: 0 });
    expect(avatarRoot(graph, second)).toBe(wall);
    expect(avatarsOf(graph, wall).sort()).toEqual([first, second].sort());
  });

  it('are pinned where they are put', () => {
    const { graph, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 120, y: 80 });
    expect(graph.requireNode(avatar)).toMatchObject({ pinned: true, position: { x: 120, y: 80 } });
  });

  it('say their parameter is gone rather than handing on zero', () => {
    const { graph, evaluator, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 0, y: 0 });
    graph.removeNode(wall);
    const result = evaluator.evaluate(graph).results.get(avatar);
    expect(result?.status).toBe('error');
    expect(result?.error).toMatch(/parameter is gone/);
  });

  it('are offered on a Number and on an avatar, and on nothing else', () => {
    const { graph, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 0, y: 0 });
    const sum = graph.addNode('math.add').id;
    const actions = (id: string) => nodeMenu(graph, id, menuState).map((item) => item.action);
    expect(actions(wall)).toContain('avatar');
    expect(actions(avatar)).toEqual(expect.arrayContaining(['avatar', 'go-to-source']));
    expect(actions(sum)).not.toContain('avatar');
  });

  it('cannot be renamed, since they are named by their parameter', () => {
    const { graph, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 0, y: 0 });
    const rename = nodeMenu(graph, avatar, menuState).find((item) => item.action === 'rename');
    expect(rename?.refusal).toBeDefined();
  });

  it('count what they feed as fed by the parameter when it is deleted', () => {
    const { graph, wall } = setup();
    const avatar = makeAvatar(graph, wall, { x: 0, y: 0 });
    const a = graph.addNode('math.add');
    const b = graph.addNode('math.add');
    graph.connect({ node: avatar, port: 'result' }, { node: a.id, port: 'a' });
    graph.connect({ node: wall, port: 'result' }, { node: b.id, port: 'a' });
    expect(deleteOutcome(graph, wall).stranded).toBe(2);
  });
});
