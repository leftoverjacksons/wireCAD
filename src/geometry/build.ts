import type { PlaneValue, Vec3 } from '../core/types.js';
import type { OpenCascadeInstance, Shape } from './kernel.js';
import { pointOnPlane } from './plane.js';

/** Gather several shapes into one, so an export can carry every visible body. */
export function compoundOf(oc: OpenCascadeInstance, shapes: readonly Shape[]): Shape {
  if (shapes.length === 1) return shapes[0]!;
  if (shapes.length === 0) throw new Error('Nothing to export');

  const compound = new oc.TopoDS_Compound();
  const builder = new oc.BRep_Builder();
  builder.MakeCompound(compound);
  for (const shape of shapes) builder.Add(compound, shape);
  builder.delete?.();
  return compound;
}

export function faceFromWire(oc: OpenCascadeInstance, wire: Shape): Shape {
  const maker = new oc.BRepBuilderAPI_MakeFace_15(wire, true);
  if (!maker.IsDone()) {
    maker.delete();
    throw new Error('Profile does not bound a planar face');
  }
  const face = maker.Face();
  maker.delete();
  return face;
}

/** Closed polygon through world-space points. */
export function wireFromPoints(oc: OpenCascadeInstance, points: readonly Vec3[]): Shape {
  if (points.length < 3) throw new Error('A profile needs at least three points');

  const wireMaker = new oc.BRepBuilderAPI_MakeWire_1();
  for (let i = 0; i < points.length; i++) {
    const from = points[i]!;
    const to = points[(i + 1) % points.length]!;
    if (from.x === to.x && from.y === to.y && from.z === to.z) continue;

    const p1 = new oc.gp_Pnt_3(from.x, from.y, from.z);
    const p2 = new oc.gp_Pnt_3(to.x, to.y, to.z);
    const edgeMaker = new oc.BRepBuilderAPI_MakeEdge_3(p1, p2);
    wireMaker.Add_1(edgeMaker.Edge());
    edgeMaker.delete();
    p1.delete();
    p2.delete();
  }

  const wire = wireMaker.Wire();
  wireMaker.delete();
  return wire;
}

/**
 * One edge of a wire: straight from one point to the next, or curved through a
 * third between them, which is how an arc of a sketch is built.
 */
export interface Segment {
  from: Vec3;
  to: Vec3;
  through?: Vec3;
  /**
   * A chain of cubic Béziers, every pole in order with `from` first and `to`
   * last: built as one B-spline edge whose poles are exactly these, so the
   * edge is the curve the sketch drew rather than one fitted through it.
   */
  poles?: Vec3[];
  /**
   * Whatever the caller wants to know this segment's edge by. Not read here:
   * it rides along through reordering, so the edge can be traced back to what
   * it was drawn from.
   */
  source?: number;
}

/**
 * One edge through a chain of cubic Béziers: 3n + 1 poles, each segment's last
 * the next one's first. As a B-spline of degree three with every inner knot
 * repeated three times, which is that chain exactly — and one edge rather than
 * n, so a side swept from it is one face without seams across it.
 *
 * Repeated three times, though, a knot tells the kernel the curve may have a
 * corner there, and it believes it: a face swept from it measures wrong (a
 * side 5% short in area) and offsets refuse it. The chain is smooth if each
 * span is given the parameter length the sketch's spline was built with —
 * the square root of the distance between its ends — so the knots are spaced
 * so, and each inner one lowered to two, which says smooth. The kernel lowers
 * one only where that leaves the curve where it was; anywhere it would not,
 * the knot stays as it is and the curve stays exactly as drawn.
 */
function bezierChainEdge(oc: OpenCascadeInstance, poles: readonly Vec3[]): Shape {
  const spans = (poles.length - 1) / 3;
  if (!Number.isInteger(spans) || spans < 1) throw new Error('A spline needs 3n + 1 poles');
  const array = new oc.TColgp_Array1OfPnt_2(1, poles.length);
  const made: Array<{ delete(): void }> = [];
  poles.forEach((p, i) => {
    const pnt = new oc.gp_Pnt_3(p.x, p.y, p.z);
    array.SetValue(i + 1, pnt);
    made.push(pnt);
  });
  const knots = new oc.TColStd_Array1OfReal_2(1, spans + 1);
  const mults = new oc.TColStd_Array1OfInteger_2(1, spans + 1);
  let along = 0;
  for (let k = 0; k <= spans; k++) {
    if (k > 0) {
      const from = poles[3 * (k - 1)]!;
      const to = poles[3 * k]!;
      along += Math.max(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z) ** 0.5, 1e-6);
    }
    knots.SetValue(k + 1, along);
    mults.SetValue(k + 1, k === 0 || k === spans ? 4 : 3);
  }
  const curve = new oc.Geom_BSplineCurve_1(array, knots, mults, 3, false);
  for (let k = 2; k <= spans; k++) curve.RemoveKnot(k, 2, 1e-7);
  const handle = new oc.Handle_Geom_Curve_2(curve);
  const maker = new oc.BRepBuilderAPI_MakeEdge_24(handle);
  if (!maker.IsDone()) {
    maker.delete();
    throw new Error('A spline here could not be made into an edge');
  }
  const edge = maker.Edge();
  maker.delete();
  handle.delete();
  knots.delete();
  mults.delete();
  array.delete();
  for (const item of made) item.delete();
  return edge;
}

/**
 * A wire of straight and curved edges, end to end, in the order given. Whether
 * it closes is the segments' to say: a loop's last one ends where its first
 * began.
 */
export function wireFromSegments(oc: OpenCascadeInstance, segments: readonly Segment[]): Shape {
  return buildWire(oc, segments, null);
}

/**
 * A wire as `wireFromSegments` builds it, and the edge each segment became,
 * in the same order: null for a segment too short to make one. The caller owns
 * the edges.
 *
 * Asked of the wire builder rather than kept from before: joining an edge to
 * the last one can replace it with a copy that shares the vertex, and only the
 * edge in the wire is the one later features will be asked about.
 */
export function wireWithEdges(
  oc: OpenCascadeInstance,
  segments: readonly Segment[],
): { wire: Shape; edges: Array<Shape | null> } {
  const edges: Array<Shape | null> = [];
  const wire = buildWire(oc, segments, edges);
  return { wire, edges };
}

function buildWire(
  oc: OpenCascadeInstance,
  segments: readonly Segment[],
  made: Array<Shape | null> | null,
): Shape {
  if (segments.length === 0) throw new Error('A wire needs at least one edge');
  const wireMaker = new oc.BRepBuilderAPI_MakeWire_1();
  const point = (p: Vec3) => new oc.gp_Pnt_3(p.x, p.y, p.z);

  for (const segment of segments) {
    const { from, to, through, poles } = segment;
    if (poles !== undefined) {
      wireMaker.Add_1(bezierChainEdge(oc, poles));
      made?.push(wireMaker.Edge());
      continue;
    }
    if (from.x === to.x && from.y === to.y && from.z === to.z) {
      made?.push(null);
      continue;
    }
    const p1 = point(from);
    const p2 = point(to);
    let edge: Shape;
    if (through === undefined) {
      const maker = new oc.BRepBuilderAPI_MakeEdge_3(p1, p2);
      edge = maker.Edge();
      maker.delete();
    } else {
      const pm = point(through);
      const arc = new oc.GC_MakeArcOfCircle_4(p1, pm, p2);
      if (!arc.IsDone()) {
        arc.delete();
        pm.delete();
        p1.delete();
        p2.delete();
        throw new Error('An arc here solved to a straight line, which no arc runs along');
      }
      const curve = new oc.Handle_Geom_Curve_2(arc.Value().get());
      const maker = new oc.BRepBuilderAPI_MakeEdge_24(curve);
      edge = maker.Edge();
      maker.delete();
      curve.delete();
      arc.delete();
      pm.delete();
    }
    wireMaker.Add_1(edge);
    made?.push(wireMaker.Edge());
    p1.delete();
    p2.delete();
  }

  if (!wireMaker.IsDone()) {
    wireMaker.delete();
    throw new Error('These edges do not join into one wire');
  }
  const wire = wireMaker.Wire();
  wireMaker.delete();
  return wire;
}

/** A wire through the points in order, left open: a curve, not an outline. */
export function polylineWire(oc: OpenCascadeInstance, points: readonly Vec3[]): Shape {
  if (points.length < 2) throw new Error('A curve needs at least two points');

  const wireMaker = new oc.BRepBuilderAPI_MakeWire_1();
  for (let i = 0; i + 1 < points.length; i++) {
    const from = points[i]!;
    const to = points[i + 1]!;
    if (from.x === to.x && from.y === to.y && from.z === to.z) continue;

    const p1 = new oc.gp_Pnt_3(from.x, from.y, from.z);
    const p2 = new oc.gp_Pnt_3(to.x, to.y, to.z);
    const edgeMaker = new oc.BRepBuilderAPI_MakeEdge_3(p1, p2);
    wireMaker.Add_1(edgeMaker.Edge());
    edgeMaker.delete();
    p1.delete();
    p2.delete();
  }

  // Every edge collapsed onto one point leaves the maker with nothing, and
  // asking it for the wire then would not fail loudly.
  if (!wireMaker.IsDone()) {
    wireMaker.delete();
    throw new Error('A curve here solved to a single point');
  }
  const wire = wireMaker.Wire();
  wireMaker.delete();
  return wire;
}

export function faceFromPoints(oc: OpenCascadeInstance, points: readonly Vec3[]): Shape {
  return faceFromWire(oc, wireFromPoints(oc, points));
}

export function polygonFace(
  oc: OpenCascadeInstance,
  plane: PlaneValue,
  uv: readonly number[],
): Shape {
  const points: Vec3[] = [];
  for (let i = 0; i + 1 < uv.length; i += 2) {
    points.push(pointOnPlane(plane, uv[i]!, uv[i + 1]!));
  }
  return faceFromPoints(oc, points);
}

export function rectangleFace(
  oc: OpenCascadeInstance,
  plane: PlaneValue,
  width: number,
  height: number,
  u: number,
  v: number,
): Shape {
  return faceFromPoints(oc, [
    pointOnPlane(plane, u, v),
    pointOnPlane(plane, u + width, v),
    pointOnPlane(plane, u + width, v + height),
    pointOnPlane(plane, u, v + height),
  ]);
}

export function circleWire(
  oc: OpenCascadeInstance,
  plane: PlaneValue,
  radius: number,
  u: number,
  v: number,
): Shape {
  const centre = pointOnPlane(plane, u, v);

  const origin = new oc.gp_Pnt_3(centre.x, centre.y, centre.z);
  const normal = new oc.gp_Dir_4(plane.normal.x, plane.normal.y, plane.normal.z);
  const axis = new oc.gp_Ax2_3(origin, normal);
  const circle = new oc.gp_Circ_2(axis, radius);

  const edgeMaker = new oc.BRepBuilderAPI_MakeEdge_8(circle);
  const wireMaker = new oc.BRepBuilderAPI_MakeWire_2(edgeMaker.Edge());
  const wire = wireMaker.Wire();

  wireMaker.delete();
  edgeMaker.delete();
  circle.delete();
  axis.delete();
  normal.delete();
  origin.delete();

  return wire;
}

export function circleFace(
  oc: OpenCascadeInstance,
  plane: PlaneValue,
  radius: number,
  u: number,
  v: number,
): Shape {
  return faceFromWire(oc, circleWire(oc, plane, radius, u, v));
}

/**
 * A face bounded by one wire with others taken out of it.
 *
 * Orientation is the caller's to get right: the outer wire has to run
 * anticlockwise about the face normal and each hole the other way. A hole wire
 * running the same way as the outer one does not fail — it quietly builds a
 * face that is wrong.
 */
export function faceWithHoles(
  oc: OpenCascadeInstance,
  outer: Shape,
  holes: readonly Shape[],
): Shape {
  const maker = new oc.BRepBuilderAPI_MakeFace_15(outer, true);
  for (const hole of holes) maker.Add(hole);

  if (!maker.IsDone()) {
    maker.delete();
    throw new Error('Those outlines do not bound a face');
  }

  const face = maker.Face();
  maker.delete();
  return face;
}
