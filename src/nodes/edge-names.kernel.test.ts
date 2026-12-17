import { describe, expect, it } from 'vitest';
import type { GeometryRef, PlaneValue, Value } from '../core/types.js';
import type { EdgeInfo, Shape } from '../geometry/kernel.js';
import { tessellate } from '../geometry/kernel.js';
import { faceNamesOf, nameMesh } from '../geometry/naming.js';
import { kernelModel, type KernelModel } from '../testing/model.js';
import { edgeRefOf, packEdgeRefs, pickedEdgeRef } from './edges.js';

const TOP: PlaneValue = {
  kind: 'plane',
  origin: { x: 0, y: 0, z: 20 },
  normal: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 },
};

/** A 60 × 40 × 20 block with a round boss of `height` joined to its top, as `boss/solid`. */
async function bossed(height: number) {
  const model = await kernelModel();
  model.graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  model.graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
  model.graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
  model.graph.addNode('sketch.circle', { id: 'dot', inputs: { plane: TOP, radius: 5, u: 30, v: 20 } });
  model.graph.addNode('solid.extrude', { id: 'boss', inputs: { distance: height, operation: 'Join' } });
  model.graph.connect({ node: 'dot', port: 'profile' }, { node: 'boss', port: 'profile' });
  model.graph.connect({ node: 'body', port: 'solid' }, { node: 'boss', port: 'target' });
  return model;
}

/** The body's edges as the viewport has them: meshed, and named. */
function meshedEdges(model: KernelModel, id: string, port = 'solid'): EdgeInfo[] {
  const value = model.result(id).outputs[port] as GeometryRef;
  const tessellation = tessellate(model.oc, value.handle as Shape);
  nameMesh(model.oc, tessellation, faceNamesOf(value));
  for (const handle of [...tessellation.faceHandles, ...tessellation.edgeHandles]) handle.delete?.();
  return tessellation.mesh.edges;
}

/** Where the rounding a fillet made sits: the centre of the faces it reports as its own. */
function roundingAt(model: KernelModel, id: string) {
  const made = (model.result(id).outputs.result as GeometryRef).newFaces as Shape[];
  expect(made.length).toBeGreaterThan(0);
  const props = new model.oc.GProp_GProps_1();
  for (const face of made) model.oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const point = props.CentreOfMass();
  const at = { x: point.X(), y: point.Y(), z: point.Z() };
  point.delete();
  props.delete();
  return at;
}

describe('a fillet that names its edge', () => {
  it("rounds the edge it was picked on after a boss grows past it, where the edge's place in the box no longer finds it", async () => {
    const model = await bossed(1);
    // The block's top back edge, as a click on it records.
    const picked = meshedEdges(model, 'boss').find(
      (edge) => Math.abs(edge.midpoint.y - 40) < 1e-6 && Math.abs(edge.midpoint.z - 20) < 1e-6,
    )!;
    expect(pickedEdgeRef(picked).name).toBe('{end(body,rect:bottom)|side(body,rect:top)}');

    for (const [id, edges] of [
      ['named', packEdgeRefs([pickedEdgeRef(picked)])],
      ['placed', packEdgeRefs([edgeRefOf(picked)])],
    ] as const) {
      model.graph.addNode('solid.fillet', { id, inputs: { radius: 2, edges: edges as Value[] } });
      model.graph.connect({ node: 'boss', port: 'solid' }, { node: id, port: 'solid' });
      expect(model.error(id)).toBeNull();
    }

    model.graph.setInput('boss', 'distance', 30);
    expect(model.error('named')).toBeNull();
    const at = roundingAt(model, 'named');
    // A 2 mm round on the edge at y = 40, z = 20 is centred just inside it.
    expect(at.y).toBeGreaterThan(39);
    expect(at.z).toBeGreaterThan(19);
    expect(at.z).toBeLessThan(20);
    expect(at.x).toBeCloseTo(30, 0);

    // The same edge kept as a place in the box: the box is now 50 tall, and
    // nothing is where the edge was.
    expect(model.error('placed')).toMatch(/no longer on this shape/);
  });

  it('says which edge is lost, by name, when one of its faces is gone', async () => {
    const model = await bossed(5);
    // The rim where the boss meets the block's top.
    const rim = meshedEdges(model, 'boss').find(
      (edge) => edge.closed && Math.abs(edge.midpoint.z - 20) < 1e-6,
    )!;
    const name = pickedEdgeRef(rim).name!;
    expect(name).toBe('{end(body,rect:bottom)|side(boss,dot:rim)}');
    model.graph.addNode('solid.fillet', { id: 'round', inputs: { radius: 1, edges: packEdgeRefs([pickedEdgeRef(rim)]) } });
    model.graph.connect({ node: 'boss', port: 'solid' }, { node: 'round', port: 'solid' });
    expect(model.error('round')).toBeNull();

    // Made a body of its own, the boss no longer stands on the block's top.
    model.graph.setInput('boss', 'operation', 'New body');
    expect(model.error('round')).toContain(name);
    expect(model.error('round')).toMatch(/no longer on this body/);
  });

  it('still rounds by place on a body that carries no names', async () => {
    const model = await bossed(5);
    // Shell does not name what it makes yet.
    model.graph.addNode('solid.shell', { id: 'hollow', inputs: { thickness: 2 } });
    model.graph.connect({ node: 'boss', port: 'solid' }, { node: 'hollow', port: 'solid' });
    const port = 'result';
    const edges = meshedEdges(model, 'hollow', port);
    expect(edges.every((edge) => edge.sides === undefined)).toBe(true);
    const straight = edges.find((edge) => !edge.closed)!;
    model.graph.addNode('solid.fillet', { id: 'round', inputs: { radius: 1, edges: packEdgeRefs([pickedEdgeRef(straight)]) } });
    model.graph.connect({ node: 'hollow', port }, { node: 'round', port: 'solid' });
    expect(model.error('round')).toBeNull();
  });
});
