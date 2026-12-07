import type { NodeDefinition, NodeSchema, PortDef, Value, Vec3 } from '../core/types.js';
import { compoundOf } from '../geometry/build.js';
import { formOf } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, kernelCall, shapeOf } from '../geometry/kernel.js';
import { stitch } from '../geometry/stitch.js';
import { asPlane } from './coerce.js';

/**
 * A body, or faces taken off one, mirrored in a plane.
 *
 * **New body** makes the mirror image alone, beside what it mirrors; **Join**
 * makes the two as one — a solid fused with its image, or a surface sewn to
 * its own — which is how half of a symmetric part becomes the whole of it.
 *
 * Which of those it is decides whether the body read stays on screen: an
 * image beside it leaves it there (`keeps`), a join replaces it. A port's
 * `keeps` is fixed per port, so the body's port is one the node grows
 * (`expand`), worked out from the operation it holds.
 *
 * Faces arrive as surfaces, each copied off its solid by a Copy Face node the
 * dialog puts in front, into slots that always keep one free (`grows`). They
 * are never kept: a face copied off only to be mirrored is not a body anyone
 * asked to see.
 */
export const MIRROR_OPERATIONS = ['New body', 'Join'] as const;

/** The port the `index`th face (from 1) is wired to. */
export const mirrorFacePort = (index: number): string => `face${index}`;

function slots(inputs: Record<string, Value>): number {
  return Math.max(1, Math.floor(Number(inputs.count ?? 1)) || 1);
}

export const mirrorSchema: NodeSchema = {
  type: 'solid.mirror',
  label: 'Mirror',
  category: 'Modify',
  inputs: [{ id: 'count', label: 'Slots', type: 'number', default: 1, hidden: true, cosmetic: true }],
  outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
  grows: { count: 'count', prefix: 'face', min: 1 },
  expand(inputs) {
    const joins = inputs.operation === 'Join';
    const ports: PortDef[] = [{ id: 'body', label: 'Body', type: 'geometry', keeps: !joins }];
    for (let index = 1; index <= slots(inputs); index++) {
      ports.push({ id: mirrorFacePort(index), label: `Face ${index}`, type: 'geometry' });
    }
    ports.push(
      { id: 'plane', label: 'Plane', type: 'plane' },
      {
        id: 'operation',
        label: 'Operation',
        type: 'string',
        default: 'New body',
        options: MIRROR_OPERATIONS,
      },
    );
    return { inputs: ports };
  },
};

export const mirrorSchemas: readonly NodeSchema[] = [mirrorSchema];

export function createMirrorNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  function solidCount(shape: Shape): number {
    const explorer = new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    let total = 0;
    while (explorer.More()) {
      total += 1;
      explorer.Next();
    }
    explorer.delete?.();
    return total;
  }

  function volumeOf(shape: Shape): number {
    const props = new oc.GProp_GProps_1();
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass() as number;
    props.delete?.();
    return volume;
  }

  function reflected(shape: Shape, origin: Vec3, normal: Vec3): Shape {
    const point = new oc.gp_Pnt_3(origin.x, origin.y, origin.z);
    const direction = new oc.gp_Dir_4(normal.x, normal.y, normal.z);
    const axes = new oc.gp_Ax2_3(point, direction);
    const trsf = new oc.gp_Trsf_1();
    trsf.SetMirror_3(axes);
    // Copied, not located: a shape carrying a mirror in its location is one
    // the booleans and sewing misread, and the copy owns nothing of the input.
    const maker = new oc.BRepBuilderAPI_Transform_2(shape, trsf, true);
    try {
      return kernelCall('Mirror', 'this shape could not be mirrored', () => {
        if (!maker.IsDone()) throw new Error('the kernel did not finish the transform');
        return maker.Shape() as Shape;
      });
    } finally {
      maker.delete?.();
      trsf.delete?.();
      axes.delete?.();
      direction.delete?.();
      point.delete?.();
    }
  }

  /** A solid and its image as one, with the seam where they met taken out. */
  function fused(original: Shape, image: Shape): Shape {
    const fuse = new oc.BRepAlgoAPI_Fuse_3(original, image);
    kernelCall('Mirror', 'the body could not be joined to its mirror image', () => fuse.Build());
    if (!fuse.IsDone()) {
      fuse.delete?.();
      throw new Error('Mirror could not join the body to its mirror image');
    }
    const joined: Shape = fuse.Shape();
    fuse.delete?.();

    // Fusing across the mirror plane leaves each face that crosses it in two,
    // split along the plane; one face is what a modeller would have made.
    const unify = new oc.ShapeUpgrade_UnifySameDomain_2(joined, true, true, false);
    unify.Build();
    const unified: Shape = unify.Shape();
    unify.delete?.();
    joined.delete?.();
    return unified;
  }

  const mirror: NodeDefinition = {
    ...mirrorSchema,
    evaluate(inputs) {
      const plane = asPlane(inputs.plane ?? null, 'plane');
      const joins = inputs.operation === 'Join';

      const faces: Shape[] = [];
      for (let index = 1; index <= slots(inputs); index++) {
        const given = inputs[mirrorFacePort(index)] ?? null;
        if (given === null) continue;
        const face = shapeOf(given, mirrorFacePort(index));
        if (formOf(oc, face) !== 'sheet') {
          throw new Error(`Face ${index} is not a face — wire a body to Body instead`);
        }
        faces.push(face);
      }
      const hasBody = inputs.body !== undefined && inputs.body !== null;
      if (hasBody && faces.length > 0) {
        throw new Error('Mirror takes a body or faces, not both — unwire one');
      }
      if (!hasBody && faces.length === 0) {
        throw new Error('Mirror needs something to mirror — wire a body or faces');
      }

      // The faces as one shape. Ours to free only when there was more than
      // one: a single face comes back as itself, and belongs to its node.
      const source = hasBody ? shapeOf(inputs.body!, 'body') : compoundOf(oc, faces);
      const ours = !hasBody && faces.length > 1;
      try {
        const form = formOf(oc, source);
        if (form === 'other') throw new Error('Mirror needs a solid, a surface or faces');
        const image = reflected(source, plane.origin, plane.normal);

        // A mirror turns a solid inside out unless the copy turns its faces
        // round with it. The kernel reports nothing either way, so the image is
        // held to what a mirror image must be: as large as what it mirrors.
        if (form === 'solid') {
          const before = volumeOf(source);
          const after = volumeOf(image);
          if (!(after > 0) || Math.abs(after - before) > Math.max(1e-6, before * 1e-6)) {
            image.delete?.();
            throw new Error('Mirror made a solid of the wrong size — the kernel misbuilt it');
          }
        }

        if (!joins) return { result: geometry(image) };

        if (form === 'solid') {
          const whole = fused(source, image);
          image.delete?.();
          if (solidCount(whole) === 0) {
            whole.delete?.();
            throw new Error('Mirror could not join the body to its mirror image');
          }
          return { result: geometry(whole) };
        }

        // A surface and its image sewn where they meet, closing into a solid
        // where they close: half a hull mirrored is the hull.
        try {
          const sewn = kernelCall('Mirror', 'the surface could not be sewn to its mirror image', () =>
            stitch(oc, [source, image], 1e-3),
          );
          image.delete?.();
          return { result: geometry(sewn.shape) };
        } catch (thrown) {
          // Not touching is not a failure: the two are one body in two pieces,
          // as a split leaves a side in several.
          if (!(thrown instanceof Error) || !/separate pieces/.test(thrown.message)) {
            image.delete?.();
            throw thrown;
          }
          const copier = new oc.BRepBuilderAPI_Copy_2(source, true, false);
          const copy: Shape = copier.Shape();
          copier.delete?.();
          return { result: geometry(compoundOf(oc, [copy, image])) };
        }
      } finally {
        if (ours) source.delete?.();
      }
    },
  };

  return [mirror];
}
