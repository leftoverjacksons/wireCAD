import { describe, expect, it } from 'vitest';
import type { GeometryRef, Value } from '../core/types.js';
import type { Shape } from '../geometry/kernel.js';
import { kernelModel } from '../testing/model.js';

/**
 * An outline of every kind of entity that bounds — a line, an arc, a spline —
 * with a circle as a hole in it, and a line apart from it that closes nothing.
 * Its entities carry ids that are not their indices, as a sketch's do once
 * something in it has been deleted.
 */
const IDS = [3, 5, 8, 9, 12, 14];

async function sketched(ids: Value[] = IDS, nextId = 15) {
  const model = await kernelModel();
  model.graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points: [0, 0, 20, 0, 20, 20, 0, 20, 20, 10, 10, 25, 8, 8, 50, 0, 60, 0],
      entities: [
        ['line', 0, 1],
        ['arc', 4, 1, 2],
        ['spline', 2, 3, 5],
        ['line', 3, 0],
        ['circle', 6, 2],
        ['line', 7, 8],
      ],
      constraints: [
        ['lockU', 0, 'originU'],
        ['lockV', 0, 'originV'],
      ],
      dims: ['originU', 0, 'originV', 0],
      ids,
      nextId,
    },
  });
  const profile = model.result('sk').outputs.profile as GeometryRef;
  return { model, oc: model.oc, profile };
}

describe('a profile knows which entity each of its edges was built from', () => {
  it('gives every edge of the profile exactly one entity, by its permanent id', async () => {
    const { oc, profile } = await sketched();
    expect(profile.sketchEdges).toBeDefined();
    const recorded = profile.sketchEdges!;

    const edges: Shape[] = [];
    const explorer = new oc.TopExp_Explorer_2(
      profile.handle,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    for (; explorer.More(); explorer.Next()) {
      const edge = explorer.Current();
      if (!edges.some((seen) => seen.IsSame(edge))) edges.push(edge);
    }
    explorer.delete();

    // Six entities, each one edge: the closed ones too.
    expect(edges).toHaveLength(6);
    expect(recorded).toHaveLength(6);
    for (const edge of edges) {
      const owners = recorded.filter((entry) => (entry.edge as Shape).IsSame(edge));
      expect(owners).toHaveLength(1);
    }
    expect(recorded.map((entry) => entry.order).sort((a, b) => a - b)).toEqual(IDS);
    // Named after the sketch node and the id, not the index.
    expect(recorded.map((entry) => entry.name).sort()).toEqual(IDS.map((id) => `sk:${id}`).sort());
  });

  it('records the edges a sweep of the profile reports a face for', async () => {
    const { oc, profile } = await sketched();
    const explorer = new oc.TopExp_Explorer_2(
      profile.handle,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    const face = explorer.Current();
    explorer.delete();

    // The bounded part: every entity except the loose line, which bounds nothing.
    const prism = new oc.BRepPrimAPI_MakePrism_1(face, new oc.gp_Vec_4(0, 0, 10), false, true);
    prism.Shape();
    const bounding = profile.sketchEdges!.filter((entry) => entry.order !== 14);
    expect(bounding).toHaveLength(5);
    for (const { edge } of bounding) expect(prism.Generated(edge).Size()).toBe(1);
    prism.delete();
  });

  it('names edges by index in a sketch that has never lost an entity', async () => {
    const { profile } = await sketched([], 0);
    expect(profile.sketchEdges!.map((entry) => entry.order).sort((a, b) => a - b)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });

  it('is unmoved by changing the ids alone: the geometry is the same', async () => {
    const before = await sketched();
    const after = await sketched([30, 31, 32, 33, 34, 35], 36);
    expect(after.model.result('sk').status).toBe('evaluated');
    const area = (shape: Shape, oc: typeof before.oc) => {
      const props = new oc.GProp_GProps_1();
      oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
      const mass = props.Mass();
      props.delete();
      return mass;
    };
    expect(area(after.profile.handle as Shape, after.oc)).toBeCloseTo(
      area(before.profile.handle as Shape, before.oc),
      9,
    );
  });
});
