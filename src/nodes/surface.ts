import type { NodeDefinition, NodeSchema } from '../core/types.js';
import { formOf } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, kernelCall, shapeOf, tessellate } from '../geometry/kernel.js';
import { asNumber } from './coerce.js';
import { echoDimensions } from './echo.js';
import { matchFaceRef } from './faceref.js';
import { thicken } from '../geometry/thicken.js';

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

export const surfaceSchemas: readonly NodeSchema[] = [copyFaceSchema, offsetSurfaceSchema, thickenSchema];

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

  return [copyFace, offset, thickened];
}
