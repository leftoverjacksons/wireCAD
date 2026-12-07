import type { NodeDefinition, NodeSchema, PortDef } from '../core/types.js';
import { formOf } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, kernelCall, shapeOf, tessellate } from '../geometry/kernel.js';
import { asNumber } from './coerce.js';
import { echoDimensions } from './echo.js';
import { matchFaceRef } from './faceref.js';
import { thicken } from '../geometry/thicken.js';
import { stitch } from '../geometry/stitch.js';

/**
 * Surfaces made from what is already there.
 *
 * Both read a body and make a new one, and leave the body they read alone: a
 * face copied off a block does not take the block away, and an offset of a
 * sheet does not move the sheet. Their inputs say so (`keeps`), which is what
 * keeps the body read on screen and in the structure.
 */

/**
 * One face of a body, taken off as a sheet. Named by where it sits rather
 * than which way it points, as Delete Face names one, because the faces most
 * worth copying — a curved top, a rounding — have no single normal.
 */
export const copyFaceSchema: NodeSchema = {
  type: 'surface.copyface',
  label: 'Copy Face',
  category: 'Surface',
  inputs: [
    { id: 'solid', label: 'Body', type: 'geometry', keeps: true },
    { id: 'fx', label: 'Face X', type: 'number', default: 0.5 },
    { id: 'fy', label: 'Face Y', type: 'number', default: 0.5 },
    { id: 'fz', label: 'Face Z', type: 'number', default: 0.5 },
    { id: 'area', label: 'Area', type: 'number', default: 0 },
  ],
  outputs: [{ id: 'surface', label: 'Surface', type: 'geometry' }],
};

/** A sheet moved along its own normals: the way it faces is the way it goes. */
export const offsetSurfaceSchema: NodeSchema = echoDimensions({
  type: 'surface.offset',
  label: 'Offset Surface',
  category: 'Surface',
  inputs: [
    { id: 'surface', label: 'Surface', type: 'geometry', keeps: true },
    { id: 'distance', label: 'Distance', type: 'number', default: 5 },
  ],
  outputs: [{ id: 'surface', label: 'Surface', type: 'geometry' }],
});

/** Which way a sheet is thickened: the side it faces, the side behind it, or both. */
export const THICKEN_DIRECTIONS = ['Front', 'Back', 'Both sides'] as const;

/**
 * A sheet given thickness, as a solid. The sheet becomes the solid — it is
 * the same body, carried on, not a new one beside it — so its input does not
 * keep it. Which side is its front is the side it is drawn orange on.
 */
export const thickenSchema: NodeSchema = echoDimensions({
  type: 'surface.thicken',
  label: 'Thicken',
  category: 'Surface',
  inputs: [
    { id: 'surface', label: 'Surface', type: 'geometry' },
    { id: 'thickness', label: 'Thickness', type: 'number', default: 2 },
    {
      id: 'direction',
      label: 'Direction',
      type: 'string',
      default: 'Front',
      options: THICKEN_DIRECTIONS,
    },
  ],
  outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
});

/** The port the `index`th surface (from 1) is wired to on a Stitch. */
export const stitchPort = (index: number): string => `surface${index}`;

/**
 * Surfaces sewn into one along the edges they share, and a solid if that
 * closes them up. It takes any number: a slot is always free beside the last
 * one wired (`grows`), so the next surface has somewhere to go.
 */
export const stitchSchema: NodeSchema = {
  type: 'surface.stitch',
  label: 'Stitch',
  category: 'Surface',
  inputs: [
    { id: 'count', label: 'Slots', type: 'number', default: 2, hidden: true, cosmetic: true },
    { id: 'tolerance', label: 'Tolerance', type: 'number', default: 0.01 },
  ],
  outputs: [
    { id: 'body', label: 'Body', type: 'geometry' },
    { id: 'closed', label: 'Closed', type: 'boolean' },
  ],
  grows: { count: 'count', prefix: 'surface', min: 2 },
  expand(inputs) {
    const count = Math.max(2, Math.floor(Number(inputs.count ?? 2)) || 2);
    const surfaces: PortDef[] = [];
    for (let index = 1; index <= count; index++) {
      surfaces.push({ id: stitchPort(index), label: `Surface ${index}`, type: 'geometry' });
    }
    return { inputs: surfaces };
  },
};

export const surfaceSchemas: readonly NodeSchema[] = [
  copyFaceSchema,
  offsetSurfaceSchema,
  thickenSchema,
  stitchSchema,
];

export function createSurfaceNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  const copyFace: NodeDefinition = {
    ...copyFaceSchema,
    evaluate(inputs) {
      const body = shapeOf(inputs.solid ?? null, 'solid');
      const ref = {
        fx: asNumber(inputs.fx ?? null, 'fx'),
        fy: asNumber(inputs.fy ?? null, 'fy'),
        fz: asNumber(inputs.fz ?? null, 'fz'),
        area: asNumber(inputs.area ?? null, 'area'),
      };

      const { mesh, faceHandles, edgeHandles } = tessellate(oc, body, 1.0, 0.6);
      const index = matchFaceRef(mesh.faces, ref);
      const face = index < 0 ? undefined : faceHandles[index];
      for (const [at, handle] of faceHandles.entries()) if (at !== index) handle.delete?.();
      for (const handle of edgeHandles) handle.delete?.();
      if (face === undefined) throw new Error('That face is not on this body any more');

      // A copy of its own, so the sheet owns nothing of the body it came from.
      const copier = new oc.BRepBuilderAPI_Copy_2(face, true, false);
      const copied = copier.Shape();
      copier.delete?.();
      face.delete?.();
      return { surface: geometry(copied) };
    },
  };

  const offset: NodeDefinition = {
    ...offsetSurfaceSchema,
    evaluate(inputs) {
      const sheet = shapeOf(inputs.surface ?? null, 'surface');
      const distance = asNumber(inputs.distance ?? null, 'distance');
      if (distance === 0) throw new Error('Offset distance must be non-zero');
      const form = formOf(oc, sheet);
      if (form !== 'sheet') {
        throw new Error(
          form === 'solid'
            ? 'Offset Surface works on surfaces, and this is a solid — copy a face off it first'
            : 'Offset Surface needs a surface',
        );
      }

      const maker = new oc.BRepOffsetAPI_MakeOffsetShape_1();
      kernelCall('Offset Surface', 'the surface cannot be offset that far', () =>
        maker.PerformByJoin(
          sheet,
          distance,
          1.0e-3,
          oc.BRepOffset_Mode.BRepOffset_Skin,
          false,
          false,
          oc.GeomAbs_JoinType.GeomAbs_Arc,
          false,
        ),
      );
      if (!maker.IsDone()) {
        maker.delete?.();
        throw new Error('Offset Surface failed — the surface cannot be offset that far');
      }
      const result: Shape = maker.Shape();
      maker.delete?.();
      // It can report success and hand back nothing; a surface that is not
      // one is no offset of it.
      if (formOf(oc, result) !== 'sheet') {
        throw new Error('Offset Surface failed — the surface cannot be offset that far');
      }
      return { surface: geometry(result) };
    },
  };

  const thickened: NodeDefinition = {
    ...thickenSchema,
    evaluate(inputs) {
      const sheet = shapeOf(inputs.surface ?? null, 'surface');
      const thickness = asNumber(inputs.thickness ?? null, 'thickness');
      if (!(thickness > 0)) throw new Error('Thickness must be more than zero');
      const form = formOf(oc, sheet);
      if (form !== 'sheet') {
        throw new Error(
          form === 'solid'
            ? 'Thicken works on surfaces, and this is a solid — copy a face off it first'
            : 'Thicken needs a surface',
        );
      }
      const direction = String(inputs.direction ?? 'Front');
      const [from, to] =
        direction === 'Back'
          ? [-thickness, 0]
          : direction === 'Both sides'
            ? [-thickness / 2, thickness / 2]
            : [0, thickness];
      const solid = kernelCall('Thicken', 'the surface could not be thickened', () =>
        thicken(oc, sheet, from, to),
      );
      return { solid: geometry(solid) };
    },
  };

  const stitched: NodeDefinition = {
    ...stitchSchema,
    evaluate(inputs) {
      const sheets: Shape[] = [];
      const count = Math.max(2, Math.floor(Number(inputs.count ?? 2)) || 2);
      for (let index = 1; index <= count; index++) {
        const given = inputs[stitchPort(index)] ?? null;
        if (given === null) continue;
        const sheet = shapeOf(given, stitchPort(index));
        const form = formOf(oc, sheet);
        if (form !== 'sheet') {
          throw new Error(
            form === 'solid'
              ? `Surface ${index} is a solid — Stitch sews surfaces`
              : `Surface ${index} is not a surface`,
          );
        }
        sheets.push(sheet);
      }
      if (sheets.length === 0) throw new Error('Stitch needs surfaces to sew together');
      const tolerance = asNumber(inputs.tolerance ?? null, 'tolerance');
      const result = kernelCall('Stitch', 'the surfaces could not be sewn together', () =>
        stitch(oc, sheets, tolerance),
      );
      return { body: geometry(result.shape), closed: result.closed };
    },
  };

  return [copyFace, offset, thickened, stitched];
}
