import { describe, expect, it } from 'vitest';
import { bodiesOf } from '../core/bodies.js';
import { bodyKey } from '../core/body.js';
import { kernelModel } from '../testing/model.js';
import { toolPort } from './solid.js';

/**
 * A 60 × 40 × 10 plate from the origin on the XY plane, and 10 × 10 × 10
 * blocks, each placed by its corner (u, v) and the height z it starts at.
 */
async function plateAndBlocks(type: string, blocks: ReadonlyArray<readonly [number, number, number]>) {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('plane.xy', { id: 'xy' });
  const solid = (id: string, width: number, height: number, u: number, v: number, z: number, depth: number) => {
    graph.addNode('plane.offset', { id: `${id}Plane`, inputs: { distance: z } });
    graph.connect({ node: 'xy', port: 'plane' }, { node: `${id}Plane`, port: 'plane' });
    graph.addNode('sketch.rectangle', { id: `${id}Rect`, inputs: { width, height, u, v } });
    graph.connect({ node: `${id}Plane`, port: 'plane' }, { node: `${id}Rect`, port: 'plane' });
    graph.addNode('solid.extrude', { id, inputs: { distance: depth } });
    graph.connect({ node: `${id}Rect`, port: 'profile' }, { node: id, port: 'profile' });
  };
  solid('plate', 60, 40, 0, 0, 0, 10);
  graph.addNode(type, { id: 'combine' });
  graph.connect({ node: 'plate', port: 'solid' }, { node: 'combine', port: 'base' });
  for (const [at, [u, v, z]] of blocks.entries()) {
    solid(`block${at + 1}`, 10, 10, u, v, z, 10);
    graph.connect({ node: `block${at + 1}`, port: 'solid' }, { node: 'combine', port: toolPort(at + 1) });
  }
  return model;
}

/** Three blocks standing on the plate, apart from each other. */
const STANDING = [[5, 15, 10], [25, 15, 10], [45, 15, 10]] as const;
/** Three blocks sunk into the plate, apart from each other. */
const SUNK = [[5, 15, 5], [25, 15, 5], [45, 15, 5]] as const;

describe('Combine nodes with several tools, on the real kernel', () => {
  it('unions three blocks onto a plate as one body', async () => {
    const model = await plateAndBlocks('solid.union', STANDING);
    expect(model.volume('combine')).toBeCloseTo(24000 + 3 * 1000, 6);
    expect(model.extent('combine').max.z).toBeCloseTo(20, 9);
    // The tools are used up; the plate is carried on.
    const bodies = bodiesOf(model.graph);
    expect(bodies.map((entry) => entry.body)).toEqual([bodyKey('combine', 'result')]);
    expect(bodies[0]?.origin).toBe(bodyKey('plate', 'solid'));
  });

  it('always keeps a slot free beside the last tool wired', () => {
    return plateAndBlocks('solid.union', STANDING).then((model) => {
      const ports = model.graph.schemaOf('combine').inputs.map((port) => port.id);
      expect(ports.filter((id) => id.startsWith('tool'))).toEqual(['tool', 'tool2', 'tool3', 'tool4']);
    });
  });

  it('cuts every tool out of the base', async () => {
    const model = await plateAndBlocks('solid.cut', SUNK);
    // Each block is half in the plate: 500 mm³ comes out for each.
    expect(model.volume('combine')).toBeCloseTo(24000 - 3 * 500, 6);
  });

  it('intersects the base with every tool in turn', async () => {
    const model = await plateAndBlocks('solid.intersect', [[0, 0, 5], [5, 0, 5]]);
    // What the plate and both blocks share: 5 × 10 × 5.
    expect(model.volume('combine')).toBeCloseTo(250, 6);
  });

  it('opens a document saved when a Union took one tool', async () => {
    const model = await plateAndBlocks('solid.union', [STANDING[0]]);
    const saved = model.graph.toJSON();
    // As such a document was written: no slot count on the node.
    for (const node of saved.nodes) if (node.id === 'combine') delete node.inputs.count;
    model.graph.restore(saved);
    expect(model.volume('combine')).toBeCloseTo(25000, 6);
    expect(model.graph.schemaOf('combine').inputs.map((port) => port.id)).toContain('tool2');
  });

  it('says what is missing when no tool is wired', async () => {
    const model = await plateAndBlocks('solid.union', []);
    expect(model.error('combine')).toMatch(/needs a tool/);
  });
});

describe('Combining leaves no seam where faces meet in one plane', () => {
  it('unions a block flush with the end of the plate into one box of six faces', async () => {
    const model = await plateAndBlocks('solid.union', []);
    const { graph } = model;
    graph.addNode('sketch.rectangle', { id: 'endRect', inputs: { width: 10, height: 40, u: 60, v: 0 } });
    graph.addNode('solid.extrude', { id: 'end', inputs: { distance: 10 } });
    graph.connect({ node: 'endRect', port: 'profile' }, { node: 'end', port: 'profile' });
    graph.connect({ node: 'end', port: 'solid' }, { node: 'combine', port: 'tool' });
    expect(model.volume('combine')).toBeCloseTo(28000, 6);
    expect(model.faceCount('combine')).toBe(6);
    expect(model.edges('combine')).toHaveLength(12);
  });

  it('joins an extruded wall onto a plate as an L of eight faces', async () => {
    const model = await kernelModel();
    const { graph } = model;
    graph.addNode('sketch.rectangle', { id: 'baseRect', inputs: { width: 60, height: 40 } });
    graph.addNode('solid.extrude', { id: 'base', inputs: { distance: 6 } });
    graph.connect({ node: 'baseRect', port: 'profile' }, { node: 'base', port: 'profile' });
    // The XZ plane looks along −Y, so a positive distance stands the wall
    // outside the plate, against its front face.
    graph.addNode('plane.xz', { id: 'xz' });
    graph.addNode('sketch.rectangle', { id: 'wallRect', inputs: { width: 60, height: 40 } });
    graph.connect({ node: 'xz', port: 'plane' }, { node: 'wallRect', port: 'plane' });
    graph.addNode('solid.extrude', { id: 'wall', inputs: { distance: 6, operation: 'Join' } });
    graph.connect({ node: 'wallRect', port: 'profile' }, { node: 'wall', port: 'profile' });
    graph.connect({ node: 'base', port: 'solid' }, { node: 'wall', port: 'target' });
    expect(model.volume('wall')).toBeCloseTo(28800, 6);
    expect(model.faceCount('wall')).toBe(8);
    expect(model.edges('wall')).toHaveLength(18);
  });
});
