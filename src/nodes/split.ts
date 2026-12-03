import type { NodeDefinition, NodeSchema, PlaneValue, Vec3 } from '../core/types.js';
import { compoundOf } from '../geometry/build.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, geometryOf, kernelCall, shapeOf, tessellate } from '../geometry/kernel.js';
import { formOf, requireSolid } from '../geometry/forms.js';
import { sideOf } from '../geometry/sides.js';
import { asPlane } from './coerce.js';
import { PIECE_TYPE } from '../core/pieces.js';

/**
 * Cutting one body into two along a plane or a surface.
 *
 * The two outputs are named by side, not by size or position: **Front** is
 * what lies on the side the plane's normal, or the surface's front, points to;
 * **Back** the rest. A name by side stays right however the body changes
 * shape, so a fillet on the front half keeps meaning the front half, and
 * nothing has to rank the pieces.
 *
 * The surface is read, not used up (`keeps`): it stays on screen and in the
 * structure, as the tool a cut was made with does in any modeller.
 */
export const splitSchema: NodeSchema = {
  type: 'solid.split',
  label: 'Split Body',
  category: 'Modify',
  inputs: [
    { id: 'solid', label: 'Solid', type: 'geometry' },
    { id: 'plane', label: 'Plane', type: 'plane' },
    { id: 'surface', label: 'Surface', type: 'geometry', keeps: true },
    // What each half is called. Cosmetic: a name is no reason to cut again.
    { id: 'frontName', label: 'Front name', type: 'string', default: '', hidden: true, cosmetic: true },
    { id: 'backName', label: 'Back name', type: 'string', default: '', hidden: true, cosmetic: true },
  ],
  outputs: [
    { id: 'front', label: 'Front', type: 'geometry' },
    { id: 'back', label: 'Back', type: 'geometry' },
  ],
};

/**
 * One body of the several a split makes, handed on unchanged.
 *
 * It does nothing to the shape. It is there to be the body: what is hidden,
 * named, moved and filleted, with an eye and a name of its own, where the
 * split's two outputs shared one node (`src/core/pieces.ts`).
 */
export const pieceSchema: NodeSchema = {
  type: PIECE_TYPE,
  label: 'Piece',
  category: 'Modify',
  inputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
  outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
};

export const splitSchemas: readonly NodeSchema[] = [splitSchema, pieceSchema];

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
  const scale = Math.cbrt(Math.max(whole, 1e-9));
  const sides = pieces.map((piece) => {
    const offset =
      (piece.centre.x - origin.x) * normal.x +
      (piece.centre.y - origin.y) * normal.y +
      (piece.centre.z - origin.z) * normal.z;
    // A piece centred on the plane cannot have come from cutting along it.
    if (Math.abs(offset) < 1e-9 * scale) {
      throw new Error('A piece of the split lies on the plane, so its side cannot be told');
    }
    return offset > 0 ? 1 : -1;
  });

  return sortBySide(pieces, sides, whole, 'plane');
}

/**
 * The pieces sorted by sides already decided, held to what a cut must be.
 *
 * A side of 0 is a piece nobody could place, which is refused rather than put
 * on either side; a cut with nothing on one side did not divide the body — a
 * tool that misses, grazes, or stops short inside it and only notches it.
 */
export function sortBySide(
  pieces: readonly Piece[],
  sides: readonly (-1 | 0 | 1)[],
  whole: number,
  tool: 'plane' | 'surface',
): Sides {
  if (pieces.length === 0) throw new Error('The split produced nothing');
  const front: number[] = [];
  const back: number[] = [];
  for (const [index, side] of sides.entries()) {
    if (side === 0) {
      throw new Error(`A piece of the split cannot be placed on either side of the ${tool}`);
    }
    (side > 0 ? front : back).push(index);
  }

  if (front.length === 0 || back.length === 0) {
    throw new Error(
      tool === 'plane'
        ? 'The plane does not cross this body, so there is nothing to split'
        : 'The surface does not cut right through this body, so there is nothing to split — ' +
            'it has to reach past the body on every side',
    );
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

  /**
   * Each piece's side of the surface, from the part of its boundary lying on
   * the surface (see `sides.ts`). Both are meshed finely, so a face on the
   * surface lies within twice the deflection of it, and no further.
   */
  function sidesBySurface(pieces: readonly Shape[], surface: Shape): (-1 | 0 | 1)[] {
    const deflection = 0.05;
    const tool = tessellate(oc, surface, deflection);
    release(tool);
    return pieces.map((piece) => {
      const mesh = tessellate(oc, piece, deflection);
      release(mesh);
      return sideOf(mesh.mesh, tool.mesh, deflection * 2 + 1e-6);
    });
  }

  function release(tessellation: { faceHandles: Shape[]; edgeHandles: Shape[] }): void {
    for (const handle of [...tessellation.faceHandles, ...tessellation.edgeHandles]) handle.delete?.();
  }

  const split: NodeDefinition = {
    ...splitSchema,
    evaluate(inputs) {
      const body = shapeOf(inputs.solid ?? null, 'solid');
      // A surface is trimmed, not split; that comes with surfaces' own editing.
      requireSolid(oc, body, 'Split Body');

      const hasPlane = inputs.plane !== undefined && inputs.plane !== null;
      const hasSurface = inputs.surface !== undefined && inputs.surface !== null;
      if (hasPlane && hasSurface) {
        throw new Error('Split Body cuts with a plane or a surface, not both — unwire one');
      }
      if (!hasPlane && !hasSurface) {
        throw new Error('Split Body needs something to cut with — wire a plane or a surface');
      }

      const plane = hasPlane ? asPlane(inputs.plane!, 'plane') : null;
      let surface: Shape | null = null;
      if (hasSurface) {
        surface = shapeOf(inputs.surface!, 'surface');
        const form = formOf(oc, surface);
        if (form !== 'sheet') {
          throw new Error(
            form === 'solid'
              ? 'Split Body cuts with a surface, and this is a solid'
              : 'Split Body needs a surface to cut with',
          );
        }
      }

      // A plane is made into a face large enough to pass through the body; a
      // surface is used as it is, so it has to be large enough already.
      const tool = plane !== null ? cuttingFace(plane, body) : surface!;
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
        const whole = massOf(body).volume;
        const sides =
          plane !== null
            ? sortPieces(pieces.map(massOf), plane, whole)
            : sortBySide(pieces.map(massOf), sidesBySurface(pieces, surface!), whole, 'surface');

        // One body per side. A side in several pieces — a plane through both
        // legs of a U — leaves as one compound, still one body to the model.
        const gather = (indices: number[]): Shape =>
          indices.length === 1 ? pieces[indices[0]!]! : compoundOf(oc, indices.map((i) => pieces[i]!));
        return { front: geometry(gather(sides.front)), back: geometry(gather(sides.back)) };
      } finally {
        toolsList.delete?.();
        argumentsList.delete?.();
        splitter.delete?.();
        // The surface belongs to the node that made it; only a plane's face is ours.
        if (plane !== null) tool.delete?.();
      }
    },
  };

  const piece: NodeDefinition = {
    ...pieceSchema,
    evaluate(inputs) {
      const value = inputs.solid ?? null;
      if (value === null) {
        throw new Error(
          'Nothing reaches this piece: the split before it made nothing on this side',
        );
      }
      const given = geometryOf(value, 'solid');
      const shape = given.handle as Shape;
      // A handle of its own on the same shape, by value: handing on the
      // split's own would give it two owners, and the cache would free it
      // twice. Oriented as it already is, so nothing about it changes;
      // `Location_1` hands back a reference into the shape, not a copy.
      const own = shape.Oriented(shape.Orientation_1()) as Shape;
      return { solid: geometry(own, given.plane) };
    },
  };

  return [split, piece];
}
