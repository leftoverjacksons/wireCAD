import { compoundOf } from './build.js';
import type { OpenCascadeInstance, Shape } from './kernel.js';

/**
 * Whether a shape is a solid, a sheet, or neither, and the parts of a profile
 * each kind of feature wants.
 *
 * A body is a solid or a sheet, and the wire carries both as `geometry`: what a
 * Move hands on is whatever it was given, which no type on a port can know
 * before evaluation. So the shape itself is asked, here, by everything that
 * needs to know (docs/product-structure.md, *A body is a solid or a sheet*).
 */

export type Form = 'solid' | 'sheet' | 'other';

function count(oc: OpenCascadeInstance, shape: Shape, kind: unknown): number {
  const explorer = new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  let total = 0;
  while (explorer.More()) {
    total += 1;
    explorer.Next();
  }
  explorer.delete();
  return total;
}

function collect(oc: OpenCascadeInstance, shape: Shape, kind: unknown, cast: (s: Shape) => Shape): Shape[] {
  const explorer = new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const found: Shape[] = [];
  while (explorer.More()) {
    // A wrapper of its own, so it outlives the explorer moving on.
    found.push(cast(explorer.Current()));
    explorer.Next();
  }
  explorer.delete();
  return found;
}

/** A solid if it holds any solid, a sheet if it holds faces and no solid. */
export function formOf(oc: OpenCascadeInstance, shape: Shape): Form {
  if (count(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID) > 0) return 'solid';
  if (count(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_FACE) > 0) return 'sheet';
  return 'other';
}

/**
 * Refuses anything but a solid, saying which feature wanted one.
 *
 * The kernel would not refuse: filleting or booleaning a sheet hands back
 * something wrong without a word, so the feature has to ask first.
 */
export function requireSolid(oc: OpenCascadeInstance, shape: Shape, feature: string): void {
  const form = formOf(oc, shape);
  if (form === 'sheet') throw new Error(`${feature} works on solids, and this is a surface`);
  if (form !== 'solid') throw new Error(`${feature} needs a solid`);
}

/** The faces a profile closes around: what a solid is extruded from. */
export function profileFaces(oc: OpenCascadeInstance, profile: Shape): Shape[] {
  return collect(oc, profile, oc.TopAbs_ShapeEnum.TopAbs_FACE, (s) => oc.TopoDS.Face_1(s));
}

/**
 * Every curve in a profile, closed or not: what a surface is extruded from.
 * A closed outline counts too — a rectangle extruded as a surface is a tube
 * with its ends open.
 */
export function profileCurves(oc: OpenCascadeInstance, profile: Shape): Shape[] {
  return collect(oc, profile, oc.TopAbs_ShapeEnum.TopAbs_WIRE, (s) => oc.TopoDS.Wire_1(s));
}

/** The shapes as one, and the wrappers that went into it let go of. */
export function gathered(oc: OpenCascadeInstance, shapes: Shape[]): Shape {
  // One shape is handed back as itself, not wrapped: it is the result, and
  // must not be let go of.
  if (shapes.length === 1) return shapes[0]!;
  const compound = compoundOf(oc, shapes);
  for (const shape of shapes) shape.delete?.();
  return compound;
}
