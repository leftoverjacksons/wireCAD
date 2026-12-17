import type { NodeDefinition, NodeSchema, Vec3 } from '../core/types.js';
import { profileCurves, profileFaces } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, geometryOf } from '../geometry/kernel.js';
import { compoundOf } from '../geometry/build.js';
import { sweepNames } from '../geometry/naming.js';
import { cross, dot, normalize } from '../geometry/plane.js';
import { asNumber } from './coerce.js';
import { echoDimensions } from './echo.js';
import { EXTRUDE_OPERATIONS, asOperation, combineWithTarget } from './solid.js';

/**
 * What a profile turns about. *Line in sketch* is a straight line drawn in the
 * sketch that closes nothing — the centre line of a turned part, drawn with
 * its half-section — and is not itself revolved. The others are the world's
 * axes, through its origin.
 */
export const REVOLVE_AXES = ['Line in sketch', 'X axis', 'Y axis', 'Z axis'] as const;

const WORLD_AXES: Record<string, Vec3> = {
  'X axis': { x: 1, y: 0, z: 0 },
  'Y axis': { x: 0, y: 1, z: 0 },
  'Z axis': { x: 0, y: 0, z: 1 },
};

export const revolveSchema: NodeSchema = echoDimensions({
  type: 'solid.revolve',
  label: 'Revolve',
  category: 'Create',
  inputs: [
    { id: 'profile', label: 'Profile', type: 'sketch' },
    { id: 'axis', label: 'Axis', type: 'string', default: 'Line in sketch', options: REVOLVE_AXES },
    { id: 'angle', label: 'Angle', type: 'number', default: 360 },
    {
      id: 'operation',
      label: 'Operation',
      type: 'string',
      default: 'New body',
      options: EXTRUDE_OPERATIONS,
    },
    { id: 'target', label: 'Target', type: 'geometry' },
  ],
  outputs: [{ id: 'solid', label: 'Solid', type: 'geometry' }],
});

export const revolveSchemas: readonly NodeSchema[] = [revolveSchema];

interface Axis {
  origin: Vec3;
  direction: Vec3;
  /** The sketch's own line it came from, which is not revolved with the rest. */
  wire?: Shape;
}

export function createRevolveNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  /** Every edge of a shape, in turn. */
  function eachEdge(shape: Shape, visit: (edge: Shape) => void): void {
    const explorer = new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    while (explorer.More()) {
      visit(oc.TopoDS.Edge_1(explorer.Current()));
      explorer.Next();
    }
    explorer.delete?.();
  }

  /**
   * The straight lines a sketch carries that close nothing: wires outside its
   * faces, of one edge, along a line.
   */
  function looseLines(profile: Shape): { wire: Shape; from: Vec3; to: Vec3 }[] {
    const lines: { wire: Shape; from: Vec3; to: Vec3 }[] = [];
    const explorer = new oc.TopExp_Explorer_2(
      profile,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
    );
    while (explorer.More()) {
      const wire = oc.TopoDS.Wire_1(explorer.Current());
      const edges: Shape[] = [];
      eachEdge(wire, (edge) => edges.push(edge));
      if (edges.length === 1) {
        const curve = new oc.BRepAdaptor_Curve_2(edges[0]);
        if (curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line) {
          const at = (t: number): Vec3 => {
            const point = curve.Value(t);
            return { x: point.X(), y: point.Y(), z: point.Z() };
          };
          lines.push({ wire, from: at(curve.FirstParameter()), to: at(curve.LastParameter()) });
        }
        curve.delete?.();
      }
      explorer.Next();
    }
    explorer.delete?.();
    return lines;
  }

  /** Points along every edge of what is to be revolved, ends included. */
  function samples(shape: Shape): Vec3[] {
    const points: Vec3[] = [];
    eachEdge(shape, (edge) => {
      const curve = new oc.BRepAdaptor_Curve_2(edge);
      const first = curve.FirstParameter();
      const last = curve.LastParameter();
      const steps = curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line ? 1 : 64;
      for (let step = 0; step <= steps; step++) {
        const point = curve.Value(first + ((last - first) * step) / steps);
        points.push({ x: point.X(), y: point.Y(), z: point.Z() });
      }
      curve.delete?.();
    });
    return points;
  }

  function axisOf(choice: string, profile: Shape): Axis {
    const world = WORLD_AXES[choice];
    if (world !== undefined) return { origin: { x: 0, y: 0, z: 0 }, direction: world };

    const lines = looseLines(profile);
    if (lines.length === 0) {
      throw new Error(
        'Draw a straight line in the sketch, apart from the outline, to revolve about — or choose the X, Y or Z axis',
      );
    }
    if (lines.length > 1) {
      throw new Error(
        `This sketch has ${lines.length} straight lines that close nothing, and any of them could be the axis — ` +
          'leave only the one to revolve about, or choose the X, Y or Z axis',
      );
    }
    const line = lines[0]!;
    const direction = normalize({
      x: line.to.x - line.from.x,
      y: line.to.y - line.from.y,
      z: line.to.z - line.from.z,
    });
    return { origin: line.from, direction, wire: line.wire };
  }

  const revolve: NodeDefinition = {
    ...revolveSchema,
    names: true,
    evaluate(inputs, { nodeId }) {
      const profile = geometryOf(inputs.profile ?? null, 'profile');
      const source = profile.handle as Shape;
      const angle = asNumber(inputs.angle ?? null, 'angle');
      if (angle === 0) throw new Error('Revolve angle must be non-zero');
      if (Math.abs(angle) > 360) throw new Error('Revolve angle must be at most 360°, either way');
      const operation = asOperation(inputs.operation ?? null);
      const choice = typeof inputs.axis === 'string' && inputs.axis !== '' ? inputs.axis : 'Line in sketch';
      if (!(REVOLVE_AXES as readonly string[]).includes(choice)) {
        throw new Error(`Axis must be one of ${REVOLVE_AXES.join(', ')}`);
      }

      const axis = axisOf(choice, source);
      const normal = profile.plane?.normal ?? { x: 0, y: 0, z: 1 };

      // An axis leaning out of the sketch's plane turns the profile through
      // itself: square to it, the profile only spins in its own plane.
      if (Math.abs(dot(axis.direction, normal)) > 1e-6) {
        throw new Error(
          `The ${choice === 'Line in sketch' ? 'line' : choice} does not lie along the sketch's plane, ` +
            'so the profile would sweep through itself — choose an axis in the plane',
        );
      }

      const parts: Shape[] = [];
      for (const part of operation === 'New surface' ? profileCurves(oc, source) : profileFaces(oc, source)) {
        if (axis.wire !== undefined && part.IsSame(axis.wire)) part.delete?.();
        else parts.push(part);
      }
      if (parts.length === 0) {
        throw new Error(
          operation === 'New surface'
            ? 'This sketch has nothing drawn in it to revolve but the axis'
            : 'This sketch closes no outline to make a solid from — revolve it as a New surface',
        );
      }
      const swept = compoundOf(oc, parts);
      const freeParts = (): void => {
        if (parts.length > 1) swept.delete?.();
        for (const part of parts) part.delete?.();
      };

      // A profile on both sides of its axis meets itself half a turn round,
      // and the kernel builds that without complaint as a body that is wrong.
      // Touching the axis is fine: a half-section drawn against its centre line.
      const across = cross(normal, axis.direction);
      let least = Infinity;
      let most = -Infinity;
      for (const point of samples(swept)) {
        const side = dot(
          { x: point.x - axis.origin.x, y: point.y - axis.origin.y, z: point.z - axis.origin.z },
          across,
        );
        least = Math.min(least, side);
        most = Math.max(most, side);
      }
      const tolerance = 1e-6 * Math.max(1, most - least);
      if (least < -tolerance && most > tolerance) {
        freeParts();
        throw new Error(
          `The profile crosses the ${choice === 'Line in sketch' ? 'axis line' : choice}, so revolving it would ` +
            'pass through itself — keep it to one side of the axis',
        );
      }

      const ax1 = new oc.gp_Ax1_2(
        new oc.gp_Pnt_3(axis.origin.x, axis.origin.y, axis.origin.z),
        new oc.gp_Dir_4(axis.direction.x, axis.direction.y, axis.direction.z),
      );
      const maker =
        Math.abs(angle) === 360
          ? new oc.BRepPrimAPI_MakeRevol_2(swept, ax1, false)
          : new oc.BRepPrimAPI_MakeRevol_1(swept, ax1, (angle * Math.PI) / 180, false);
      const done = maker.IsDone();
      const solid = done ? maker.Shape() : null;
      // A whole turn has no ends: what would be its caps is the profile itself.
      const capped = Math.abs(angle) !== 360 && operation !== 'New surface';
      const named = solid === null ? undefined : sweepNames(oc, maker, nodeId, profile, parts, solid, capped);
      maker.delete();
      ax1.delete();
      freeParts();
      if (solid === null) throw new Error('Revolve failed to build');

      if (operation === 'New body' || operation === 'New surface') {
        return { solid: geometry(solid, undefined, undefined, { faceNames: named }) };
      }
      return { solid: combineWithTarget(oc, operation, solid, inputs.target ?? null, named) };
    },
  };

  return [revolve];
}
