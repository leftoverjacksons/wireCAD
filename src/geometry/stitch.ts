import type { OpenCascadeInstance, Shape } from './kernel.js';
import { ownCopy, volumeOf } from './thicken.js';

/**
 * Surfaces sewn together along the edges they share.
 *
 * Sewing is the kernel's own (`BRepBuilderAPI_Sewing`), given copies: it
 * loosens the edges it joins in place, and the sheets it is handed are other
 * nodes' outputs. What it makes is checked rather than trusted, since a sew
 * that joins nothing reports nothing either.
 */
export interface Stitched {
  readonly shape: Shape;
  /** Whether the sheets closed up, and so became a solid. */
  readonly closed: boolean;
}

function countOf(oc: OpenCascadeInstance, shape: Shape, kind: unknown): number {
  const explorer = new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  let total = 0;
  while (explorer.More()) {
    total += 1;
    explorer.Next();
  }
  explorer.delete?.();
  return total;
}

export function stitch(oc: OpenCascadeInstance, sheets: readonly Shape[], tolerance: number): Stitched {
  if (!(tolerance > 0)) throw new Error('the tolerance must be more than zero');
  const faces = sheets.reduce((total, sheet) => total + countOf(oc, sheet, oc.TopAbs_ShapeEnum.TopAbs_FACE), 0);
  if (faces < 2) throw new Error('it needs at least two faces to sew together');

  const sewing = new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, false);
  for (const sheet of sheets) sewing.Add(ownCopy(oc, sheet));
  sewing.Perform(new oc.Handle_Message_ProgressIndicator_1());
  const free = sewing.NbFreeEdges();
  const sewn: Shape = sewing.SewedShape();
  sewing.delete?.();

  // Every face given comes back, or sewing lost some.
  if (countOf(oc, sewn, oc.TopAbs_ShapeEnum.TopAbs_FACE) !== faces) {
    throw new Error('sewing lost some of the faces');
  }
  // One piece, or some sheet met none of the others: a body is one thing. A
  // face that met nothing comes back loose, not in a shell of its own.
  let pieces = 0;
  let joined = 0;
  const shells = new oc.TopExp_Explorer_2(sewn, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  while (shells.More()) {
    pieces += 1;
    joined += countOf(oc, shells.Current(), oc.TopAbs_ShapeEnum.TopAbs_FACE);
    shells.Next();
  }
  shells.delete?.();
  pieces += faces - joined;
  if (pieces !== 1) {
    throw new Error(`the surfaces make ${pieces} separate pieces — they do not all meet within ${tolerance} mm`);
  }
  if (free > 0) return { shape: sewn, closed: false };

  const explorer = new oc.TopExp_Explorer_2(sewn, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const maker = new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(explorer.Current()));
  explorer.delete?.();
  let solid: Shape = maker.Solid();
  maker.delete?.();
  // A sewn shell faces whichever way its first face did; turned in, the solid
  // measures negative, and is turned out.
  const volume = volumeOf(oc, solid);
  if (volume < 0) solid = solid.Reversed();
  if (!(Math.abs(volume) > 0)) throw new Error('the closed surfaces enclose nothing');
  return { shape: solid, closed: true };
}
