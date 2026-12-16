import { describe, expect, it } from 'vitest';
import { createKernelRegistry } from '../nodes/kernel-nodes.js';
import { loadTestKernel } from '../testing/kernel.js';
import { DesignSession } from './session.js';

async function session(): Promise<DesignSession> {
  const oc = await loadTestKernel();
  return new DesignSession(oc, createKernelRegistry(oc));
}

/** A 60 × 40 × 10 plate, as a model would build it by command. */
async function plate(): Promise<DesignSession> {
  const design = await session();
  design.add('sketch.rectangle', { width: 60, height: 40 }, { id: 'base' });
  design.add('solid.extrude', { distance: 10 }, { id: 'plate', label: 'Plate' });
  design.connect('base', 'plate');
  return design;
}

describe('a design built by command, on the real kernel', () => {
  it('reports each body by name, with its kind, volume, extent and distinct faces and edges', async () => {
    const report = (await plate()).report();
    expect(report.errors).toEqual([]);
    expect(report.bodies).toHaveLength(1);
    const [body] = report.bodies;
    expect(body).toMatchObject({
      body: 'plate/solid',
      name: 'Plate',
      form: 'solid',
      faces: 6,
      edges: 12,
    });
    expect(body!.volume).toBeCloseTo(24000, 3);
    expect(body!.min).toEqual({ x: 0, y: 0, z: 0 });
    expect(body!.max).toEqual({ x: 60, y: 40, z: 10 });
  });

  it('says which node failed and why, rather than leaving a body out without a word', async () => {
    const design = await plate();
    design.set('plate', { distance: 0 });
    const report = design.report();
    expect(report.errors).toEqual([
      {
        node: 'plate',
        label: 'Plate',
        error: expect.stringMatching(/non-zero/) as unknown as string,
      },
    ]);
    expect(report.bodies).toEqual([]);
  });

  it('refuses an input the node does not have, naming the ones it does', async () => {
    const design = await plate();
    expect(() => design.set('plate', { length: 5 })).toThrow(/no input "length" — it has profile, distance/);
    expect(() => design.add('solid.nonsense', {})).toThrow(/no node type/);
    expect(() => design.connect('base/nothing', 'plate')).toThrow(/no output "nothing"/);
  });

  it('gives each edge the reference Fillet takes, and a fillet built from it rounds that edge', async () => {
    const design = await plate();
    const top = design
      .edges('plate')
      .filter((edge) => edge.midpoint.z === 10)
      .map((edge) => edge.ref);
    expect(top).toHaveLength(4);
    design.add('solid.fillet', { radius: 2, edges: top.flat() }, { id: 'round' });
    design.connect('plate', 'round');
    const report = design.report();
    expect(report.errors).toEqual([]);
    const rounded = report.bodies.find((body) => body.body === 'round/result' || body.body.startsWith('round/'));
    // Each of the four top edges loses (1 − π/4)·r² of section along its length.
    const lost = (1 - Math.PI / 4) * 4 * (2 * 60 + 2 * 40);
    expect(rounded?.volume).toBeLessThan(24000 - lost * 0.9);
    expect(rounded?.volume).toBeGreaterThan(24000 - lost * 1.1);
  });

  it('names the top face by its direction and rank, the way Shell takes it', async () => {
    const design = await plate();
    const top = design.faces('plate').find((face) => face.normal.z === 1);
    expect(top?.byDirection).toEqual([0, 0, 1, 0]);
    expect(top?.byPlace).toMatchObject({ fx: 0.5, fy: 0.5, fz: 1, area: 2400 });
  });

  it('comes back the same from the text it saves', async () => {
    const design = await plate();
    const again = await session();
    again.load(design.text());
    expect(again.report()).toEqual(design.report());
  });

  it('lists node types with their inputs, defaults and choices', async () => {
    const [extrude] = (await session()).types(['solid.extrude']);
    expect(extrude?.inputs.find((port) => port.id === 'operation')?.options).toContain('Cut');
    expect(extrude?.inputs.find((port) => port.id === 'distance')?.default).toBe(10);
    expect(extrude?.outputs.map((port) => port.id)).toEqual(['solid']);
  });

  it('hides a construction plane, and the hiding survives being saved and read back', async () => {
    const built = await plate();
    built.add('plane.offset', { distance: 2 }, { id: 'floor' });
    built.setShown('floor', false);
    const again = new DesignSession(built.oc, built.registry);
    again.load(built.text());
    expect(again.graph.getNode('floor')?.visible).toBe(false);
    again.setShown('floor', true);
    expect(again.graph.getNode('floor')?.visible).toBeUndefined();
  });

  it('drives a feature from parameters through an expression, linked as the editor links it', async () => {
    const built = await session();
    built.add('math.number', { value: 94 }, { id: 'width', label: 'Width' });
    built.add('math.number', { value: 0.2 }, { id: 'gap', label: 'Lid clearance' });
    built.add('math.expression', { formula: 'width + 2*lid_clearance' }, { id: 'lidWidth' });
    built.add('sketch.rectangle', { height: 40 }, { id: 'r' });
    built.connect('lidWidth', 'r/width');
    built.add('solid.extrude', { distance: 2 }, { id: 'lid' });
    built.connect('r', 'lid/profile');
    expect(built.report().bodies[0]!.max.x).toBeCloseTo(94.4, 9);

    built.set('gap', { value: 0.15 });
    expect(built.report().bodies[0]!.max.x).toBeCloseTo(94.3, 9);

    // Renamed, the formula follows; removed, its feeders go with it.
    built.rename('gap', 'Gap');
    expect(built.graph.inputValue('lidWidth', 'formula')).toBe('width + 2*gap');
    const before = built.graph.allNodes().length;
    built.remove('lidWidth');
    expect(built.graph.allNodes()).toHaveLength(before - 3);
  });

  it('groups a feature with the expression and avatars that drive it, and refuses a group a wire would leave and re-enter', async () => {
    const built = await session();
    built.add('math.number', { value: 94 }, { id: 'width', label: 'Width' });
    built.add('math.number', { value: 2 }, { id: 'wall', label: 'Wall' });
    built.add('math.expression', { formula: 'width + 2*wall' }, { id: 'outer' });
    built.add('sketch.rectangle', { height: 40 }, { id: 'r' });
    built.connect('outer', 'r/width');
    built.add('solid.extrude', { distance: 2 }, { id: 'plate' });
    built.connect('r', 'plate/profile');

    // The sketch is between the expression and the extrude: leaving it out
    // would make a wire leave the group and come back in.
    expect(() => built.group('Broken', ['outer', 'plate'])).toThrow(/wired between them/);
    expect(built.graph.allGroups()).toHaveLength(0);

    const params = built.group('Parameters', ['width', 'wall'], { id: 'params', rolled: true });
    const part = built.group('Plate', ['outer', 'r', 'plate'], { id: 'part' });
    expect([params, part]).toEqual(['params', 'part']);
    // The expression's two feeder avatars came along without being named.
    expect(built.graph.nodesIn('part')).toHaveLength(5);
    expect(built.graph.getGroup('params')?.collapsed).toBe(true);

    const again = new DesignSession(built.oc, built.registry);
    again.load(built.text());
    expect(again.graph.getGroup('part')?.label).toBe('Plate');

    // Let go of and made again, a group can take in a node added since.
    built.add('math.expression', { formula: 'wall + 4' }, { id: 'thick' });
    built.connect('thick', 'plate/distance');
    built.ungroup('part');
    expect(built.graph.getGroup('part')).toBeUndefined();
    built.group('Plate', ['outer', 'r', 'plate', 'thick'], { id: 'part' });
    expect(built.graph.nodesIn('part')).toHaveLength(7);

    // A part grouped after another is laid out below it, as it was made.
    built.add('sketch.rectangle', {}, { id: 'r2' });
    built.add('solid.extrude', { distance: 1 }, { id: 'lid' });
    built.connect('r2', 'lid/profile');
    built.group('Lid', ['r2', 'lid'], { id: 'lidPart' });
    expect(built.graph.requireGroup('lidPart').position.y).toBeGreaterThan(built.graph.requireGroup('part').position.y);
  });

  it('feeds a named expression into a feature through an avatar, and reads it by name in another formula', async () => {
    const built = await session();
    built.add('math.number', { value: 94 }, { id: 'width', label: 'Width' });
    built.add('math.expression', { formula: 'width + 4' }, { id: 'outer', label: 'Outer width' });
    built.add('math.expression', { formula: 'outer_width / 2' }, { id: 'half', label: 'Half' });
    built.add('sketch.rectangle', { height: 40 }, { id: 'r' });
    const avatar = built.use('half', 'r/width');
    built.add('solid.extrude', { distance: 2 }, { id: 'plate' });
    built.connect('r', 'plate/profile');
    expect(built.graph.requireNode(avatar).type).toBe('math.avatar');
    expect(built.report().bodies[0]!.max.x).toBeCloseTo(49, 9);
    built.set('width', { value: 96 });
    expect(built.report().bodies[0]!.max.x).toBeCloseTo(50, 9);
    expect(() => built.use('r', 'plate/distance')).toThrow(/not a Number or an Expression/);
  });
});
