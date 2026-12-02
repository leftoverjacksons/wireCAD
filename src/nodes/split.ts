import type { NodeDefinition, NodeSchema, PlaneValue, Vec3 } from '../core/types.js';
import { compoundOf } from '../geometry/build.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, kernelCall, shapeOf } from '../geometry/kernel.js';
import { requireSolid } from '../geometry/forms.js';
import { asPlane } from './coerce.js';

/**
 * Cutting one body into two along a plane.
 *
 * The two outputs are named by side, not by size or position: **Front** is
 * what lies on the side the plane's normal points to, **Back** the rest. A
 * name by side stays right however the body changes shape, so a fillet on the
 * front half keeps meaning the front half, and nothing has to rank the pieces.
 */
export const splitSchema: NodeSchema = {
  type: 'solid.split',
  label: 'Split Body',
  category: 'Modify',
  inputs: [
    { id: 'solid', label: 'Solid', type: 'geometry' },
    { id: 'plane', label: 'Plane', type: 'plane' },
  ],
  outputs: [
    { id: 'front', label: 'Front', type: 'geometry' },
    { id: 'back', label: 'Back', type: 'geometry' },
  ],
};

export const splitSchemas: readonly NodeSchema[] = [splitSchema];

/** One solid the cut produced: how much of it there is, and where it sits. */
export interface Piece {
  volume: number;
  centre: Vec3;
}

export interface Sides {
  /** Indices into the pieces, on the side the normal points to. */
  front: number[];
  back: number[];
}

/**
 * Which side of the plane each piece is on, after checking the cut did what a
 * cut should.
 *
 * Kept apart from the kernel so the rules can be tested without it. A piece of
 * a body cut by a plane lies wholly on one side, and a half-space is convex, so
 * the piece's centre of mass lies on that side too: classifying by it is exact,
 * not a guess.
 *
 * The kernel does not throw when it fails; it hands back something wrong. So
 * the result is held to what a cut must be: something on each side — a plane
 * that misses the body, or only grazes it, leaves it whole — and pieces that
 * add up to the body, or material was lost or invented.
 */
export function sortPieces(pieces: readonly Piece[], plane: PlaneValue, whole: number): Sides {
  if (pieces.length === 0) throw new Error('The split produced nothing');

  const { origin, normal } = plane;
  const front: number[] = [];
  const back: number[] = [];
  const scale = Math.cbrt(Math.max(whole, 1e-9));

  for (const [index, piece] of pieces.entries()) {
    const offset =
      (piece.centre.x - origin.x) * normal.x +
      (piece.centre.y - origin.y) * normal.y +
      (piece.centre.z - origin.z) * normal.z;
    // A piece centred on the plane cannot have come from cutting along it.
    if (Math.abs(offset) < 1e-9 * scale) {
      throw new Error('A piece of the split lies on the plane, so its side cannot be told');
    }
    (offset > 0 ? front : back).push(index);
  }

  if (front.length === 0 || back.length === 0) {
    throw new Error('The plane does not cross this body, so there is nothing to split');
  }

  const total = pieces.reduce((sum, piece) => sum + Math.abs(piece.volume), 0);
  if (Math.abs(total - whole) > Math.max(1e-3, whole * 1e-5)) {
    throw new Error(
      `The pieces do not add up to the body (${total.toFixed(3)} of ${whole.toFixed(3)} mm³)`,
    );
  }

  return { front, back };
}

export function createSplitNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  function massOf(shape: Shape): Piece {
    const props = new oc.GProp_GProps_1();
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass();
    const centre = props.CentreOfMass();
    const piece = { volume, centre: { x: centre.X(), y: centre.Y(), z: centre.Z() } };
    centre.delete?.();
    props.delete?.();
    return piece;
  }

  /** The body's bounding box, as a centre and the length of its diagonal. */
  function extentOf(shape: Shape): { centre: Vec3; diagonal: number } {
    const box = new oc.Bnd_Box_1();
    oc.BRepBndLib.Add(shape, box, false);
    const min = box.CornerMin();
    const max = box.CornerMax();
    const extent = {
      centre: { x: (min.X() + max.X()) / 2, y: (min.Y() + max.Y()) / 2, z: (min.Z() + max.Z()) / 2 },
      diagonal: Math.hypot(max.X() - min.X(), max.Y() - min.Y(), max.Z() - min.Z()),
    };
    min.delete?.();
    max.delete?.();
    box.delete?.();
    return extent;
  }

  /**
   * The plane as a face large enough to pass right through the body.
   *
   * The splitter cuts with faces, not with infinite planes, and a face that
   * stops short of the body's far side only notches it. Sized from the body's
   * own extent and how far the plane's origin is from it, so it is always
   * large enough and never absurdly so.
   */
  function cuttingFace(plane: PlaneValue, body: Shape): Shape {
    const { centre, diagonal } = extentOf(body);
    const reach =
      Math.hypot(
        centre.x - plane.origin.x,
        centre.y - plane.origin.y,
        centre.z - plane.origin.z,
      ) +
      diagonal +
      1;

    const point = new oc.gp_Pnt_3(plane.origin.x, plane.origin.y, plane.origin.z);
    const direction = new oc.gp_Dir_4(plane.normal.x, plane.normal.y, plane.normal.z);
    const surface = new oc.gp_Pln_3(point, direction);
    const maker = new oc.BRepBuilderAPI_MakeFace_9(surface, -reach, reach, -reach, reach);
    const face = maker.Face();
    maker.delete?.();
    surface.delete?.();
    direction.delete?.();
    point.delete?.();
    return face;
  }

  function solidsOf(shape: Shape): Shape[] {
    const found: Shape[] = [];
    const explorer = new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    while (explorer.More()) {
      // A wrapper of its own, so it outlives the explorer moving on.
      found.push(oc.TopoDS.Solid_1(explorer.Current()));
      explorer.Next();
    }
    explorer.delete();
    return found;
  }

  const split: NodeDefinition = {
    ...splitSchema,
    evaluate(inputs) {
      const body = shapeOf(inputs.solid ?? null, 'solid');
      // A surface is trimmed, not split; that comes with surfaces' own editing.
      requireSolid(oc, body, 'Split Body');
      if (inputs.plane === undefined || inputs.plane === null) {
        throw new Error('Split Body needs a plane — wire one into Plane');
      }
      const plane = asPlane(inputs.plane, 'plane');

      const tool = cuttingFace(plane, body);
      const splitter = new oc.BRepAlgoAPI_Splitter_1();
      const argumentsList = new oc.TopTools_ListOfShape_1();
      const toolsList = new oc.TopTools_ListOfShape_1();
      try {
        argumentsList.Append_1(body);
        toolsList.Append_1(tool);
        splitter.SetArguments(argumentsList);
        splitter.SetTools(toolsList);
        kernelCall('Split Body', 'the plane could not cut this body', () => splitter.Build());
        if (!splitter.IsDone()) throw new Error('Split Body failed to build');

        const pieces = solidsOf(splitter.Shape());
        const sides = sortPieces(pieces.map(massOf), plane, massOf(body).volume);

        // One body per side. A side in several pieces — a plane through both
        // legs of a U — leaves as one compound, still one body to the model.
        const gather = (indices: number[]): Shape =>
          indices.length === 1 ? pieces[indices[0]!]! : compoundOf(oc, indices.map((i) => pieces[i]!));
        return { front: geometry(gather(sides.front)), back: geometry(gather(sides.back)) };
      } finally {
        toolsList.delete?.();
        argumentsList.delete?.();
        splitter.delete?.();
        tool.delete?.();
      }
    },
  };

  return [split];
}
