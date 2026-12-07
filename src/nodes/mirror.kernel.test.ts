import { describe, expect, it } from 'vitest';
import { bodiesOf } from '../core/bodies.js';
import { bodyKey } from '../core/body.js';
import { formOf } from '../geometry/forms.js';
import { kernelModel } from '../testing/model.js';
import { mirrorFacePort } from './mirror.js';

/** Where faces of a 60 × 40 × 20 block sit, and how big they are. */
const FACES = {
  top: { fx: 0.5, fy: 0.5, fz: 1, area: 2400 },
  right: { fx: 1, fy: 0.5, fz: 0.5, area: 800 },
  front: { fx: 0.5, fy: 0, fz: 0.5, area: 1200 },
} as const;

/**
 * A 60 × 40 × 20 block, and a Face Plane on its right face (+X) to mirror in.
 * Also the planes of its left and right faces, for a Mid Plane between them.
 */
async function block() {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  for (const [id, nx] of [['right', 1], ['left', -1]] as const) {
    graph.addNode('face.plane', { id: `${id}Plane`, inputs: { nx, ny: 0, nz: 0, rank: 0 } });
    graph.connect({ node: 'block', port: 'solid' }, { node: `${id}Plane`, port: 'solid' });
  }
  graph.addNode('solid.mirror', { id: 'mirror' });
  return model;
}

function mirrorBody(model: Awaited<ReturnType<typeof block>>, plane: string, operation: string) {
  model.graph.setInput('mirror', 'operation', operation);
  model.graph.connect({ node: 'block', port: 'solid' }, { node: 'mirror', port: 'body' });
  model.graph.connect({ node: plane, port: 'plane' }, { node: 'mirror', port: 'plane' });
}

/** Copies the named faces off the block and wires them into the mirror's slots. */
function mirrorFaces(
  model: Awaited<ReturnType<typeof block>>,
  names: readonly (keyof typeof FACES)[],
  plane: string,
  operation: string,
) {
  const { graph } = model;
  graph.setInput('mirror', 'operation', operation);
  for (const [at, name] of names.entries()) {
    graph.addNode('surface.copyface', { id: name, inputs: { ...FACES[name] } });
    graph.connect({ node: 'block', port: 'solid' }, { node: name, port: 'solid' });
    graph.connect({ node: name, port: 'surface' }, { node: 'mirror', port: mirrorFacePort(at + 1) });
  }
  graph.connect({ node: plane, port: 'plane' }, { node: 'mirror', port: 'plane' });
}

describe('Mirror, on the real kernel', () => {
  it('makes a block’s image on the far side of its right face, the same size', async () => {
    const model = await block();
    mirrorBody(model, 'rightPlane', 'New body');
    const original = model.extent('block');
    const image = model.extent('mirror');
    expect(model.volume('mirror')).toBeCloseTo(48000, 6);
    expect(image.min.x).toBeCloseTo(original.max.x, 9);
    expect(image.max.x).toBeCloseTo(original.max.x + 60, 9);
    expect(image.min.z).toBeCloseTo(original.min.z, 9);
  });

  it('leaves the block on screen beside a new body, and replaces it when joining', async () => {
    const apart = await block();
    mirrorBody(apart, 'rightPlane', 'New body');
    const bodies = bodiesOf(apart.graph).map((entry) => entry.body);
    expect(bodies).toContain(bodyKey('block', 'solid'));
    expect(bodies).toContain(bodyKey('mirror', 'result'));

    const joined = await block();
    mirrorBody(joined, 'rightPlane', 'Join');
    const entries = bodiesOf(joined.graph);
    expect(entries.map((entry) => entry.body)).not.toContain(bodyKey('block', 'solid'));
    // The joined body is the block carried on, under its name.
    expect(entries.find((entry) => entry.body === bodyKey('mirror', 'result'))?.origin).toBe(
      bodyKey('block', 'solid'),
    );
  });

  it('joins a block to its image across the face they share into one block of six faces', async () => {
    const model = await block();
    mirrorBody(model, 'rightPlane', 'Join');
    const shape = model.shape('mirror');
    expect(model.volume('mirror')).toBeCloseTo(96000, 6);
    expect(model.extent('mirror').max.x - model.extent('mirror').min.x).toBeCloseTo(120, 9);
    const { oc } = model;
    let faces = 0;
    let solids = 0;
    for (const [kind, add] of [
      [oc.TopAbs_ShapeEnum.TopAbs_FACE, () => (faces += 1)],
      [oc.TopAbs_ShapeEnum.TopAbs_SOLID, () => (solids += 1)],
    ] as const) {
      const explorer = new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      while (explorer.More()) {
        add();
        explorer.Next();
      }
      explorer.delete();
    }
    expect(solids).toBe(1);
    // The seam along the mirror plane is gone: one face where two met.
    expect(faces).toBe(6);
  });

  it('mirrors a block onto itself in the Mid Plane of its two ends', async () => {
    const model = await block();
    model.graph.addNode('plane.mid', { id: 'mid' });
    model.graph.connect({ node: 'leftPlane', port: 'plane' }, { node: 'mid', port: 'a' });
    model.graph.connect({ node: 'rightPlane', port: 'plane' }, { node: 'mid', port: 'b' });
    mirrorBody(model, 'mid', 'New body');
    const original = model.extent('block');
    const image = model.extent('mirror');
    expect(image.min.x).toBeCloseTo(original.min.x, 9);
    expect(image.max.x).toBeCloseTo(original.max.x, 9);
    model.graph.setInput('mirror', 'operation', 'Join');
    expect(model.volume('mirror')).toBeCloseTo(48000, 6);
  });

  it('mirrors a surface into a surface of the same area', async () => {
    const model = await block();
    model.graph.addNode('surface.copyface', { id: 'sheet', inputs: { ...FACES.top } });
    model.graph.connect({ node: 'block', port: 'solid' }, { node: 'sheet', port: 'solid' });
    model.graph.addNode('plane.xy', { id: 'xy' });
    model.graph.connect({ node: 'sheet', port: 'surface' }, { node: 'mirror', port: 'body' });
    model.graph.connect({ node: 'xy', port: 'plane' }, { node: 'mirror', port: 'plane' });
    expect(formOf(model.oc, model.shape('mirror'))).toBe('sheet');
    expect(model.area('mirror')).toBeCloseTo(2400, 6);
    expect(model.extent('mirror').max.z).toBeCloseTo(-model.extent('block').max.z, 9);
  });

  it('mirrors faces picked off a solid, as one surface', async () => {
    const model = await block();
    mirrorFaces(model, ['top', 'front'], 'rightPlane', 'New body');
    expect(formOf(model.oc, model.shape('mirror'))).toBe('sheet');
    expect(model.area('mirror')).toBeCloseTo(2400 + 1200, 6);
    expect(model.extent('mirror').min.x).toBeCloseTo(model.extent('block').max.x, 9);
    // The copies were only made to be mirrored: neither stays on screen.
    const bodies = bodiesOf(model.graph).map((entry) => entry.body);
    expect(bodies).not.toContain(bodyKey('top', 'surface'));
  });

  it('sews a face to its image where they meet, and keeps two that do not as one body', async () => {
    const touching = await block();
    mirrorFaces(touching, ['top'], 'rightPlane', 'Join');
    expect(touching.error('mirror')).toBeNull();
    expect(touching.area('mirror')).toBeCloseTo(4800, 6);
    expect(touching.extent('mirror').max.x - touching.extent('mirror').min.x).toBeCloseTo(120, 9);

    const apart = await block();
    apart.graph.addNode('plane.offset', { id: 'beyond', inputs: { distance: 10 } });
    apart.graph.connect({ node: 'rightPlane', port: 'plane' }, { node: 'beyond', port: 'plane' });
    mirrorFaces(apart, ['top'], 'beyond', 'Join');
    expect(apart.error('mirror')).toBeNull();
    expect(apart.area('mirror')).toBeCloseTo(4800, 6);
    expect(apart.extent('mirror').max.x - apart.extent('mirror').min.x).toBeCloseTo(140, 9);
  });

  it('refuses a body and faces at once, and nothing at all', async () => {
    const both = await block();
    mirrorFaces(both, ['top'], 'rightPlane', 'New body');
    both.graph.connect({ node: 'block', port: 'solid' }, { node: 'mirror', port: 'body' });
    expect(both.error('mirror')).toMatch(/a body or faces, not both/);

    const neither = await block();
    neither.graph.connect({ node: 'rightPlane', port: 'plane' }, { node: 'mirror', port: 'plane' });
    expect(neither.error('mirror')).toMatch(/needs something to mirror/);
  });
});
