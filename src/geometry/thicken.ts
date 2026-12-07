import { formOf } from './forms.js';
import type { OpenCascadeInstance, Shape } from './kernel.js';

/**
 * A sheet given thickness, made into a solid.
 *
 * The kernel's own ways of doing this are not usable in this build. The
 * offset algorithm that can thicken (`BRepOffset_MakeOffset`) is not bound;
 * `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` is bound in its older form,
 * without the thickening flag; and `BRepOffset_MakeSimpleOffset` refuses a
 * flat sheet and builds an L-shaped one with its walls running below where
 * the sheet stands. So the solid is put together here from parts that work:
 *
 *   - the sheet offset to each side of the thickness, by the same call Offset
 *     Surface makes (or the sheet itself, on the side the thickness starts);
 *   - a ruled wall between each edge of the one's boundary and the matching
 *     edge of the other's;
 *   - the lot sewn into a closed shell, and the shell made a solid.
 *
 * Matching edges is the one step that needs care. Lofting one boundary to
 * the other was tried first: it pairs edges from wherever each loop happens
 * to start, and the walls came out twisted, with the volume 17% out and no
 * complaint. Pairing them here, by where they lie, is what makes them square.
 */

interface Point {
  x: number;
  y: number;
  z: number;
}

/** An edge of a boundary, the way the loop runs through it. */
interface Run {
  edge: Shape;
  start: Point;
  end: Point;
  /** A point a quarter of the way along, to tell which way a closed edge runs. */
  quarter: Point;
}

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function pointOf(oc: OpenCascadeInstance, vertex: Shape): Point {
  const p = oc.BRep_Tool.Pnt(vertex);
  const point = { x: p.X(), y: p.Y(), z: p.Z() };
  p.delete?.();
  return point;
}

/** The point at a fraction of the way along an edge, in the direction it runs. */
function along(oc: OpenCascadeInstance, edge: Shape, fraction: number): Point {
  const curve = new oc.BRepAdaptor_Curve_2(edge);
  const first = curve.FirstParameter();
  const last = curve.LastParameter();
  const reversed = edge.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED;
  const t = reversed ? last - (last - first) * fraction : first + (last - first) * fraction;
  const p = curve.Value(t);
  const point = { x: p.X(), y: p.Y(), z: p.Z() };
  p.delete?.();
  curve.delete?.();
  return point;
}

function runOf(oc: OpenCascadeInstance, edge: Shape): Run {
  return {
    edge,
    start: pointOf(oc, oc.TopExp.FirstVertex(edge, true)),
    end: pointOf(oc, oc.TopExp.LastVertex(edge, true)),
    quarter: along(oc, edge, 0.25),
  };
}

function reversedRun(oc: OpenCascadeInstance, run: Run): Run {
  const edge = run.edge.Reversed();
  return { edge, start: run.end, end: run.start, quarter: along(oc, edge, 0.25) };
}

/**
 * The edges of a sheet that only one face has: its boundary. An edge a face
 * meets twice is a seam, where a closed face joins itself, and is not one.
 */
export function boundaryEdges(oc: OpenCascadeInstance, sheet: Shape): Shape[] {
  const seen: Array<{ edge: Shape; uses: number }> = [];
  const faces = new oc.TopExp_Explorer_2(sheet, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  while (faces.More()) {
    const edges = new oc.TopExp_Explorer_2(
      faces.Current(),
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    while (edges.More()) {
      const edge = oc.TopoDS.Edge_1(edges.Current());
      if (oc.BRep_Tool.Degenerated(edge)) {
        edge.delete?.();
      } else {
        const known = seen.find((entry) => entry.edge.IsSame(edge));
        if (known === undefined) seen.push({ edge, uses: 1 });
        else {
          known.uses += 1;
          edge.delete?.();
        }
      }
      edges.Next();
    }
    edges.delete?.();
    faces.Next();
  }
  faces.delete?.();

  const boundary: Shape[] = [];
  for (const entry of seen) {
    if (entry.uses === 1) boundary.push(entry.edge);
    else entry.edge.delete?.();
  }
  return boundary;
}

/** Boundary edges chained end to end into closed loops, each edge turned to follow its loop. */
function loopsOf(oc: OpenCascadeInstance, edges: readonly Shape[], tolerance: number): Run[][] {
  const left = edges.map((edge) => runOf(oc, edge));
  const loops: Run[][] = [];
  while (left.length > 0) {
    const loop = [left.shift()!];
    for (;;) {
      const tail = loop[loop.length - 1]!;
      if (distance(tail.end, loop[0]!.start) <= tolerance) break;
      const index = left.findIndex(
        (run) => distance(run.start, tail.end) <= tolerance || distance(run.end, tail.end) <= tolerance,
      );
      if (index < 0) throw new Error('its edge does not close up into a loop');
      const [next] = left.splice(index, 1);
      loop.push(distance(next!.start, tail.end) <= tolerance ? next! : reversedRun(oc, next!));
    }
    loops.push(loop);
  }
  return loops;
}

const centreOf = (loop: readonly Run[]): Point => {
  const sum = loop.reduce(
    (acc, run) => ({ x: acc.x + run.quarter.x, y: acc.y + run.quarter.y, z: acc.z + run.quarter.z }),
    { x: 0, y: 0, z: 0 },
  );
  return { x: sum.x / loop.length, y: sum.y / loop.length, z: sum.z / loop.length };
};

/**
 * The other loop's edges, one for each of this loop's, running the same way:
 * every way of laying one loop against the other — each starting edge, each
 * direction — and the one whose edges lie nearest theirs.
 */
function matched(oc: OpenCascadeInstance, loop: readonly Run[], other: readonly Run[]): Run[] {
  const n = loop.length;
  if (other.length !== n) throw new Error('the offset changed the shape of its edge');
  let best: { cost: number; shift: number; step: 1 | -1 } | null = null;
  for (const step of [1, -1] as const) {
    for (let shift = 0; shift < n; shift++) {
      let cost = 0;
      for (let i = 0; i < n; i++) {
        const partner = other[(((shift + step * i) % n) + n) % n]!;
        const target = loop[i]!;
        // Run against each other: the partner of an edge runs the same way.
        cost +=
          step === 1
            ? distance(target.start, partner.start) + distance(target.quarter, partner.quarter)
            : distance(target.start, partner.end) + distance(target.quarter, along(oc, partner.edge, 0.75));
      }
      if (best === null || cost < best.cost) best = { cost, shift, step };
    }
  }
  const { shift, step } = best!;
  return loop.map((_, i) => {
    const partner = other[(((shift + step * i) % n) + n) % n]!;
    return step === 1 ? partner : reversedRun(oc, partner);
  });
}

/**
 * A copy owning nothing of the shape it was made from, with its placement
 * built into its geometry. Both matter to sewing:
 *
 *   - Sewing changes what it is given in place, raising the tolerance of the
 *     edges it joins, and the sheet handed to a node is another node's
 *     output, held in the cache and drawn on screen.
 *   - A face copied off a body keeps that body's placement as a location
 *     rather than in its surface. Sewn beside offsets that have none, it came
 *     back as loose faces, its edges left 30 mm tolerant, and nothing closed.
 */
export function ownCopy(oc: OpenCascadeInstance, shape: Shape): Shape {
  const trsf = shape.Location_1().Transformation();
  const bare = shape.Located(new oc.TopLoc_Location_1());
  const transform = new oc.BRepBuilderAPI_Transform_2(bare, trsf, true);
  const copied: Shape = transform.Shape();
  transform.delete?.();
  return copied;
}

/** The sheet moved along its normals; the sheet itself for no distance. */
function offsetSheet(oc: OpenCascadeInstance, sheet: Shape, by: number): Shape {
  if (by === 0) return sheet;
  const maker = new oc.BRepOffsetAPI_MakeOffsetShape_1();
  maker.PerformByJoin(
    sheet,
    by,
    1.0e-3,
    oc.BRepOffset_Mode.BRepOffset_Skin,
    false,
    false,
    // Intersection, not Arc: an arc at a corner adds a face, and the two
    // boundaries would no longer have an edge for each other's edge.
    oc.GeomAbs_JoinType.GeomAbs_Intersection,
    false,
  );
  const done = maker.IsDone();
  const result: Shape = maker.Shape();
  maker.delete?.();
  if (!done || formOf(oc, result) !== 'sheet') {
    throw new Error('the surface cannot be offset that far — it curves too tightly for the thickness');
  }
  return result;
}

export function volumeOf(oc: OpenCascadeInstance, shape: Shape): number {
  const props = new oc.GProp_GProps_1();
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  const volume = props.Mass();
  props.delete?.();
  return volume;
}

function areaOf(oc: OpenCascadeInstance, shape: Shape): number {
  const props = new oc.GProp_GProps_1();
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  const area = props.Mass();
  props.delete?.();
  return area;
}

/**
 * The solid between the sheet offset by `from` and by `to`, `from < to`: 0 and
 * the thickness grows it along its front, minus the thickness and 0 behind
 * it, and half either way both.
 */
export function thicken(oc: OpenCascadeInstance, sheet: Shape, from: number, to: number): Shape {
  const thickness = to - from;
  if (!(thickness > 0)) throw new Error('the thickness must be more than zero');

  // Offset from the copy, not the sheet: an offset of a placed sheet keeps
  // the placement too, and sews no better than the sheet itself would.
  const own = ownCopy(oc, sheet);
  const back = offsetSheet(oc, own, from);
  const front = offsetSheet(oc, own, to);
  const tolerance = Math.max(1e-4, thickness * 1e-3);

  const backLoops = loopsOf(oc, boundaryEdges(oc, back), tolerance);
  const frontLoops = loopsOf(oc, boundaryEdges(oc, front), tolerance);
  if (backLoops.length !== frontLoops.length) throw new Error('the offset changed the shape of its edge');

  const sewing = new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, false);
  sewing.Add(back);
  sewing.Add(front);
  const unclaimed = [...frontLoops];
  for (const loop of backLoops) {
    // Each loop with the one on the other side nearest it: a sheet with a
    // hole has two, and the hole's walls must not be built to the outside.
    const centre = centreOf(loop);
    unclaimed.sort((a, b) => distance(centreOf(a), centre) - distance(centreOf(b), centre));
    const partners = matched(oc, loop, unclaimed.shift()!);
    for (const [i, run] of loop.entries()) {
      const wall = oc.BRepFill.Face(run.edge, partners[i]!.edge);
      sewing.Add(wall);
    }
  }
  sewing.Perform(new oc.Handle_Message_ProgressIndicator_1());
  const free = sewing.NbFreeEdges();
  const sewn: Shape = sewing.SewedShape();
  sewing.delete?.();
  if (free > 0) throw new Error('its sides could not be closed up');

  const solids: Shape[] = [];
  const shells = new oc.TopExp_Explorer_2(sewn, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  while (shells.More()) {
    const maker = new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(shells.Current()));
    let solid: Shape = maker.Solid();
    maker.delete?.();
    // A shell sewn this way faces whichever way its first face did; a solid
    // with its faces turned in measures negative, and is turned out.
    if (volumeOf(oc, solid) < 0) solid = solid.Reversed();
    solids.push(solid);
    shells.Next();
  }
  shells.delete?.();
  if (solids.length === 0) throw new Error('its sides could not be closed up');

  let result: Shape;
  if (solids.length === 1) result = solids[0]!;
  else {
    const builder = new oc.BRep_Builder();
    const compound = new oc.TopoDS_Compound();
    builder.MakeCompound(compound);
    for (const solid of solids) builder.Add(compound, solid);
    builder.delete?.();
    result = compound;
  }

  // Held to what a thickening is: about its area times its thickness. Exact
  // for a flat sheet; a curved one is thicker on one side than the other, and
  // a corner adds or takes a little. Twisted walls were far outside this.
  const expected = areaOf(oc, sheet) * thickness;
  const volume = volumeOf(oc, result);
  if (!(volume > 0) || Math.abs(volume - expected) > expected * 0.25) {
    throw new Error('the solid it made is not the right size — the surface may be too complex to thicken here');
  }
  return result;
}
