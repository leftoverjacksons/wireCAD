import type {
  FaceName,
  GeometryRef,
  NodeDefinition,
  NodeSchema,
  PlaneValue,
  PortDef,
  SketchEdge,
  Value,
  Vec3,
} from '../core/types.js';
import { circleWire, compoundOf, faceFromWire, wireWithEdges } from '../geometry/build.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, geometryOf, kernelCall, shapeOf } from '../geometry/kernel.js';
import { carryNames, entityName, faceNamesOf, sweepNames } from '../geometry/naming.js';
import { pointOnPlane } from '../geometry/plane.js';
import { withoutSeamsNamed } from '../geometry/seams.js';
import { profileCurves, profileFaces, requireSolid } from '../geometry/forms.js';
import { WORLD_XY } from '../geometry/plane.js';
import { asList, asNumber, asPlane, asPositive } from './coerce.js';
import { echoDimensions } from './echo.js';

type ExtrudeOperation = (typeof EXTRUDE_OPERATIONS)[number];

export function asOperation(value: unknown): ExtrudeOperation {
  if (value === null || value === undefined || value === '') return 'New body';
  if (typeof value !== 'string' || !EXTRUDE_OPERATIONS.includes(value as ExtrudeOperation)) {
    throw new Error(`Operation must be one of ${EXTRUDE_OPERATIONS.join(', ')}`);
  }
  return value as ExtrudeOperation;
}

export const rectangleSchema: NodeSchema = echoDimensions({
  type: 'sketch.rectangle',
  label: 'Rectangle',
  category: 'Sketch',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane', default: WORLD_XY },
    { id: 'width', label: 'Width', type: 'number', default: 40 },
    { id: 'height', label: 'Height', type: 'number', default: 25 },
    { id: 'u', label: 'U', type: 'number', default: 0 },
    { id: 'v', label: 'V', type: 'number', default: 0 },
  ],
  outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
});

export const circleSchema: NodeSchema = echoDimensions({
  type: 'sketch.circle',
  label: 'Circle',
  category: 'Sketch',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane', default: WORLD_XY },
    { id: 'radius', label: 'Radius', type: 'number', default: 8 },
    { id: 'u', label: 'U', type: 'number', default: 0 },
    { id: 'v', label: 'V', type: 'number', default: 0 },
  ],
  outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
});

/**
 * A drawn sketch. `points` holds the shape as drawn and is what decides how many
 * corners there are; each corner then gets its own named, wireable pair of
 * dimensions that default to the drawn value. Editing one, or driving it from a
 * parameter, overrides that corner without disturbing the rest.
 */
export const polygonSchema: NodeSchema = {
  type: 'sketch.polygon',
  label: 'Profile',
  category: 'Sketch',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane', default: WORLD_XY },
    { id: 'points', label: 'Points', type: 'list', default: [], hidden: true },
  ],
  outputs: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
  expand(inputs) {
    const drawn = Array.isArray(inputs.points) ? inputs.points : [];
    const corners = Math.floor(drawn.length / 2);

    const dimensions: PortDef[] = [];
    for (let corner = 0; corner < corners; corner++) {
      const u = drawn[corner * 2];
      const v = drawn[corner * 2 + 1];
      dimensions.push(
        { id: cornerPort(corner, 'u'), label: `P${corner + 1} U`, type: 'number', default: u ?? 0 },
        { id: cornerPort(corner, 'v'), label: `P${corner + 1} V`, type: 'number', default: v ?? 0 },
      );
    }

    // Echoed as outputs too, so one corner can drive something else without a
    // separate parameter node standing in the middle.
    return {
      inputs: dimensions,
      outputs: dimensions.map((port) => ({ ...port, echoes: port.id })),
    };
  },
};

export function cornerPort(corner: number, axis: 'u' | 'v'): string {
  return `p${corner + 1}${axis}`;
}

/** What an extrude does when it meets the body it is pointed at. */
/**
 * What an extrude does with what it makes. *New surface* sweeps the sketch's
 * curves rather than filling its outlines: an open line becomes a sheet, and a
 * closed outline a tube with its ends open.
 */
export const EXTRUDE_OPERATIONS = ['New body', 'Join', 'Cut', 'Intersect', 'New surface'] as const;

export const extrudeSchema: NodeSchema = echoDimensions({
  type: 'solid.extrude',
  label: 'Extrude',
  category: 'Create',
  inputs: [
    { id: 'profile', label: 'Profile', type: 'sketch' },
    { id: 'distance', label: 'Distance', type: 'number', default: 10 },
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

/** The port the `index`th tool (from 1) of a Combine node is wired to. */
export const toolPort = (index: number): string => (index === 1 ? 'tool' : `tool${index}`);

/**
 * A base and any number of tools: everything unioned onto the base, cut from
 * it, or intersected with it. The first tool keeps the port it always had,
 * so documents saved with one still open; the rest are grown beside it, one
 * always free (`grows`).
 */
function booleanSchema(type: string, label: string): NodeSchema {
  return {
    type,
    label,
    category: 'Combine',
    inputs: [
      { id: 'base', label: 'Base', type: 'geometry' },
      { id: 'tool', label: 'Tool', type: 'geometry' },
      { id: 'count', label: 'Slots', type: 'number', default: 1, hidden: true, cosmetic: true },
    ],
    outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
    grows: { count: 'count', prefix: 'tool', min: 1 },
    expand(inputs) {
      const count = Math.max(1, Math.floor(Number(inputs.count ?? 1)) || 1);
      const more: PortDef[] = [];
      for (let index = 2; index <= count; index++) {
        more.push({ id: toolPort(index), label: `Tool ${index}`, type: 'geometry' });
      }
      return { inputs: more };
    },
  };
}

const booleanOperations = [
  { schema: booleanSchema('solid.cut', 'Cut'), constructor: 'BRepAlgoAPI_Cut_3' },
  { schema: booleanSchema('solid.union', 'Union'), constructor: 'BRepAlgoAPI_Fuse_3' },
  { schema: booleanSchema('solid.intersect', 'Intersect'), constructor: 'BRepAlgoAPI_Common_3' },
] as const;

export const geometrySchemas: readonly NodeSchema[] = [
  rectangleSchema,
  circleSchema,
  polygonSchema,
  extrudeSchema,
  ...booleanOperations.map((operation) => operation.schema),
];

/**
 * What a feature made, joined to, cut from or intersected with the body wired
 * to its Target, with the faces of both carrying their names into the result.
 * What it made is consumed, with the faces in `madeNames`; the target belongs
 * to its node.
 */
export function combineWithTarget(
  oc: OpenCascadeInstance,
  operation: 'Join' | 'Cut' | 'Intersect',
  made: Shape,
  target: Value | null,
  madeNames?: readonly FaceName[],
): GeometryRef {
  if (target === null) {
    throw new Error(`${operation} needs a target body — wire one into Target`);
  }
  const constructors = {
    Join: 'BRepAlgoAPI_Fuse_3',
    Cut: 'BRepAlgoAPI_Cut_3',
    Intersect: 'BRepAlgoAPI_Common_3',
  } as const;

  const into = shapeOf(target, 'target');
  requireSolid(oc, into, operation);
  const combine = new oc[constructors[operation]](into, made);
  kernelCall(operation, 'this shape cannot be combined with the target', () => combine.Build());
  if (!combine.IsDone()) {
    combine.delete?.();
    throw new Error(`${operation} failed to build`);
  }
  const result = combine.Shape();
  // Asked before the combine is let go of: the history is its to tell.
  const carried = carryNames(oc, combine, [...faceNamesOf(target as GeometryRef), ...(madeNames ?? [])], result);
  combine.delete?.();
  for (const { face } of madeNames ?? []) (face as Shape).delete?.();
  const merged = withoutSeamsNamed(oc, result, carried);
  return geometry(merged.shape, undefined, undefined, { faceNames: merged.faceNames });
}

/**
 * A closed outline of straight edges through these points, in order, as a
 * face, with each edge named for the profile: `labels[i]` for the edge from
 * point i to the next. The sketch's corners are its points, so the edges are
 * known by where they start.
 */
function outlineProfile(
  oc: OpenCascadeInstance,
  node: string,
  plane: PlaneValue,
  uv: readonly number[],
  labels: readonly string[],
): GeometryRef {
  const corners: Vec3[] = [];
  for (let i = 0; i + 1 < uv.length; i += 2) corners.push(pointOnPlane(plane, uv[i]!, uv[i + 1]!));
  const segments = corners.map((from, i) => ({ from, to: corners[(i + 1) % corners.length]!, source: i }));
  const { wire, edges } = wireWithEdges(oc, segments);
  const face = faceFromWire(oc, wire);
  const sketchEdges: SketchEdge[] = [];
  edges.forEach((edge, i) => {
    if (edge !== null) sketchEdges.push({ edge, name: entityName(node, labels[i]!), order: i });
  });
  return geometry(face, plane, undefined, { sketchEdges });
}

export function createGeometryNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  const rectangle: NodeDefinition = {
    ...rectangleSchema,
    names: true,
    evaluate(inputs, { nodeId }) {
      const plane = asPlane(inputs.plane ?? null, 'plane');
      const width = asPositive(inputs.width ?? null, 'width');
      const height = asPositive(inputs.height ?? null, 'height');
      const u = asNumber(inputs.u ?? null, 'u');
      const v = asNumber(inputs.v ?? null, 'v');
      // Anticlockwise from the corner at (u, v), as an outer loop must run.
      const uv = [u, v, u + width, v, u + width, v + height, u, v + height];
      return { profile: outlineProfile(oc, nodeId, plane, uv, ['bottom', 'right', 'top', 'left']) };
    },
  };

  const circle: NodeDefinition = {
    ...circleSchema,
    names: true,
    evaluate(inputs, { nodeId }) {
      const plane = asPlane(inputs.plane ?? null, 'plane');
      const wire = circleWire(
        oc,
        plane,
        asPositive(inputs.radius ?? null, 'radius'),
        asNumber(inputs.u ?? null, 'u'),
        asNumber(inputs.v ?? null, 'v'),
      );
      const explorer = new oc.TopExp_Explorer_2(
        wire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      );
      const rim = explorer.Current();
      explorer.delete();
      return {
        profile: geometry(faceFromWire(oc, wire), plane, undefined, {
          sketchEdges: [{ edge: rim, name: entityName(nodeId, 'rim'), order: 0 }],
        }),
      };
    },
  };

  const polygon: NodeDefinition = {
    ...polygonSchema,
    names: true,
    evaluate(inputs, { nodeId }) {
      const plane = asPlane(inputs.plane ?? null, 'plane');
      const raw = asList(inputs.points ?? null, 'points');

      if (raw.length < 6) throw new Error('A profile needs at least three points');
      if (raw.length % 2 !== 0) throw new Error('Points must be pairs of U and V');

      // Each corner comes from its own port, which the schema defaulted to the
      // drawn value, so an untouched profile is exactly what was drawn.
      const corners = raw.length / 2;
      const uv: number[] = [];
      for (let corner = 0; corner < corners; corner++) {
        for (const axis of ['u', 'v'] as const) {
          const portId = cornerPort(corner, axis);
          const value = inputs[portId];
          if (typeof value !== 'number' || Number.isNaN(value)) {
            throw new Error(`P${corner + 1} ${axis.toUpperCase()} is not a number`);
          }
          uv.push(value);
        }
      }

      const labels = Array.from({ length: corners }, (_, i) => String(i));
      return { profile: outlineProfile(oc, nodeId, plane, uv, labels) };
    },
  };

  const extrude: NodeDefinition = {
    ...extrudeSchema,
    names: true,
    evaluate(inputs, { nodeId }) {
      const profile = geometryOf(inputs.profile ?? null, 'profile');
      const distance = asNumber(inputs.distance ?? null, 'distance');
      if (distance === 0) throw new Error('Extrude distance must be non-zero');

      // Follow the sketch plane, the way a CAD extrude defaults to the profile normal.
      const normal = profile.plane?.normal ?? { x: 0, y: 0, z: 1 };
      const direction = new oc.gp_Vec_4(
        normal.x * distance,
        normal.y * distance,
        normal.z * distance,
      );
      const operation = asOperation(inputs.operation ?? null);

      // A solid is filled from what the sketch closes; a surface is swept from
      // every curve in it. Each takes only its own part of the profile, so a
      // line drawn beside an outline does not grow a sheet off a solid.
      const source = profile.handle as Shape;
      const parts =
        operation === 'New surface' ? profileCurves(oc, source) : profileFaces(oc, source);
      if (parts.length === 0) {
        direction.delete();
        throw new Error(
          operation === 'New surface'
            ? 'This sketch has nothing drawn in it to sweep'
            : 'This sketch closes no outline to make a solid from — extrude it as a New surface',
        );
      }
      // The parts outlive the compound: the sweep is asked about each of them,
      // and about their edges, once it has been made.
      const swept = compoundOf(oc, parts);
      const maker = new oc.BRepPrimAPI_MakePrism_1(swept, direction, false, true);
      const solid = maker.Shape();
      const named = sweepNames(oc, maker, nodeId, profile, parts, solid, operation !== 'New surface');
      maker.delete();
      if (parts.length > 1) swept.delete?.();
      for (const part of parts) part.delete?.();
      direction.delete();

      if (operation === 'New body' || operation === 'New surface') {
        return { solid: geometry(solid, undefined, undefined, { faceNames: named }) };
      }

      // Cutting a bore is the same feature as raising a boss, pointed the other
      // way, so the combine lives here rather than in a node of its own.
      return { solid: combineWithTarget(oc, operation, solid, inputs.target ?? null, named) };
    },
  };

  const booleans: NodeDefinition[] = booleanOperations.map(({ schema, constructor }) => ({
    ...schema,
    evaluate(inputs) {
      const base = shapeOf(inputs.base ?? null, 'base');
      requireSolid(oc, base, schema.label);
      const tools: { shape: Shape; value: Value }[] = [];
      const count = Math.max(1, Math.floor(Number(inputs.count ?? 1)) || 1);
      for (let index = 1; index <= count; index++) {
        const given = inputs[toolPort(index)] ?? null;
        if (given === null) continue;
        const tool = shapeOf(given, toolPort(index));
        requireSolid(oc, tool, schema.label);
        tools.push({ shape: tool, value: given });
      }
      if (tools.length === 0) throw new Error(`${schema.label} needs a tool — wire a body to Tool`);

      // One tool at a time, each onto what the last made: the union of all,
      // the base less all of them, or what every one of them shares with it.
      // Only the intermediate results are ours to free; the base and the tools
      // belong to the nodes that made them.
      // The names are carried the same way, each step's from the last; only
      // the faces named along the way are ours to free.
      let result: Shape = base;
      let names: FaceName[] = [...faceNamesOf(inputs.base as GeometryRef)];
      const freeNames = (): void => {
        if (result !== base) for (const { face } of names) (face as Shape).delete?.();
      };
      for (const tool of tools) {
        const operation = new oc[constructor](result, tool.shape);
        kernelCall(schema.label, 'these shapes cannot be combined', () => operation.Build());
        if (!operation.IsDone()) {
          operation.delete();
          freeNames();
          if (result !== base) result.delete?.();
          throw new Error(`${schema.label} failed to build`);
        }
        const next: Shape = operation.Shape();
        const carried = carryNames(oc, operation, [...names, ...faceNamesOf(tool.value as GeometryRef)], next);
        operation.delete();
        freeNames();
        if (result !== base) result.delete?.();
        result = next;
        names = carried;
      }
      if (result === base) return { result: geometry(result) };
      const merged = withoutSeamsNamed(oc, result, names);
      return { result: geometry(merged.shape, undefined, undefined, { faceNames: merged.faceNames }) };
    },
  }));

  return [rectangle, circle, polygon, extrude, ...booleans];
}
