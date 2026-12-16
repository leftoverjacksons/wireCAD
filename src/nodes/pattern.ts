import type { NodeDefinition, NodeSchema, PortDef, Value, Vec3 } from '../core/types.js';
import { compoundOf } from '../geometry/build.js';
import { formOf, requireSolid } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { geometry, kernelCall, shapeOf } from '../geometry/kernel.js';
import { WORLD_XY, planeYAxis } from '../geometry/plane.js';
import { withoutSeams } from '../geometry/seams.js';
import { asNumber, asPlane } from './coerce.js';
import { combineWithTarget } from './solid.js';

/**
 * A body repeated: along the two axes of a plane (Rectangular Pattern), or
 * about an axis (Circular Pattern). The body itself is the first copy, where
 * it stands; the rest are copies of it.
 *
 * What comes out is one body: the copies fused where they touch or overlap,
 * or gathered as one compound where they are apart — four holes' worth of
 * cylinders is one tool for a Cut. With *Join*, *Cut* or *Intersect* it is
 * combined with the body wired to Target straight away, as an extrude's is.
 *
 * The body patterned is never kept on screen: the pattern holds it, in its
 * own place, so it would be drawn twice. The target is replaced when combined
 * with, and kept when the pattern is a new body beside it. A port's `keeps` is
 * fixed per port, so the geometry ports come from `expand`, worked out from
 * the operation. Target is listed first so that, when combined, the body
 * carried on is the target (`originOf` follows the first input that does not
 * keep), as a Cut carries its base and consumes its tool.
 *
 * A rectangular pattern only translates, which faces and edges are found
 * again across. A circular one rotates its copies: a face or edge referenced
 * downstream by direction may now have a turned copy matching it as well.
 */
export const PATTERN_OPERATIONS = ['New body', 'Join', 'Cut', 'Intersect'] as const;

/**
 * What a circular pattern turns about. The world's axes go through its
 * origin; *Plane normal* is the line square to the plane wired in, through
 * the plane's origin — for a face's plane, the middle of the face.
 */
export const PATTERN_AXES = ['Z axis', 'X axis', 'Y axis', 'Plane normal'] as const;

/** Past this many copies a pattern is far more likely a typo than a design. */
const MOST_COPIES = 1000;

const WORLD_AXES: Record<string, Vec3> = {
  'X axis': { x: 1, y: 0, z: 0 },
  'Y axis': { x: 0, y: 1, z: 0 },
  'Z axis': { x: 0, y: 0, z: 1 },
};

const operationPort: PortDef = {
  id: 'operation',
  label: 'Operation',
  type: 'string',
  default: 'New body',
  options: PATTERN_OPERATIONS,
};

function geometryPorts(inputs: Record<string, Value>): PortDef[] {
  const apart = inputs.operation === undefined || inputs.operation === null || inputs.operation === 'New body';
  return [
    { id: 'target', label: 'Target', type: 'geometry', keeps: apart },
    { id: 'body', label: 'Body', type: 'geometry' },
  ];
}

export const rectangularPatternSchema: NodeSchema = {
  type: 'solid.pattern',
  label: 'Rectangular Pattern',
  category: 'Modify',
  inputs: [
    { id: 'plane', label: 'Plane', type: 'plane', default: WORLD_XY },
    { id: 'xCount', label: 'X count', type: 'number', default: 2 },
    { id: 'xSpacing', label: 'X spacing', type: 'number', default: 20 },
    { id: 'yCount', label: 'Y count', type: 'number', default: 1 },
    { id: 'ySpacing', label: 'Y spacing', type: 'number', default: 20 },
    operationPort,
  ],
  outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
  expand: (inputs) => ({ inputs: geometryPorts(inputs) }),
};

export const circularPatternSchema: NodeSchema = {
  type: 'solid.circularpattern',
  label: 'Circular Pattern',
  category: 'Modify',
  inputs: [
    { id: 'axis', label: 'Axis', type: 'string', default: 'Z axis', options: PATTERN_AXES },
    { id: 'plane', label: 'Plane', type: 'plane', default: WORLD_XY },
    { id: 'count', label: 'Count', type: 'number', default: 4 },
    { id: 'angle', label: 'Angle', type: 'number', default: 360 },
    operationPort,
  ],
  outputs: [{ id: 'result', label: 'Result', type: 'geometry' }],
  expand: (inputs) => ({ inputs: geometryPorts(inputs) }),
};

export const patternSchemas: readonly NodeSchema[] = [rectangularPatternSchema, circularPatternSchema];

function asCount(value: Value, label: string): number {
  const count = asNumber(value, label);
  if (!Number.isInteger(count) || count < 1) throw new Error(`${label} must be a whole number, at least 1`);
  return count;
}

function asPatternOperation(value: Value): (typeof PATTERN_OPERATIONS)[number] {
  if (value === null || value === undefined || value === '') return 'New body';
  if (typeof value !== 'string' || !(PATTERN_OPERATIONS as readonly string[]).includes(value)) {
    throw new Error(`Operation must be one of ${PATTERN_OPERATIONS.join(', ')}`);
  }
  return value as (typeof PATTERN_OPERATIONS)[number];
}

/** Where each copy goes: a translation, or a turn about an axis. */
type Placement =
  | { kind: 'move'; by: Vec3 }
  | { kind: 'turn'; origin: Vec3; axis: Vec3; radians: number };

/** The places of a rectangular pattern, the body's own first. */
export function gridPlacements(
  xAxis: Vec3,
  yAxis: Vec3,
  xCount: number,
  xSpacing: number,
  yCount: number,
  ySpacing: number,
): Placement[] {
  const places: Placement[] = [];
  for (let j = 0; j < yCount; j++) {
    for (let i = 0; i < xCount; i++) {
      const a = i * xSpacing;
      const b = j * ySpacing;
      places.push({
        kind: 'move',
        by: { x: a * xAxis.x + b * yAxis.x, y: a * xAxis.y + b * yAxis.y, z: a * xAxis.z + b * yAxis.z },
      });
    }
  }
  return places;
}

/**
 * The turns of a circular pattern. A whole turn shares 360° out among the
 * copies, so the last does not land on the first; less than that spans the
 * angle given, with a copy at each end.
 */
export function turnAngles(count: number, angle: number): number[] {
  const whole = Math.abs(angle) === 360;
  const step = count === 1 ? 0 : whole ? angle / count : angle / (count - 1);
  return Array.from({ length: count }, (_, index) => index * step);
}

export function createPatternNodes(oc: OpenCascadeInstance): NodeDefinition[] {
  function measure(shape: Shape, form: 'solid' | 'sheet'): number {
    const props = new oc.GProp_GProps_1();
    if (form === 'solid') oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    else oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
    const amount = props.Mass() as number;
    props.delete?.();
    return amount;
  }

  function solidCount(shape: Shape): number {
    const explorer = new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    let total = 0;
    while (explorer.More()) {
      total += 1;
      explorer.Next();
    }
    explorer.delete?.();
    return total;
  }

  type Box = { min: Vec3; max: Vec3 };

  function boxOf(shape: Shape): Box {
    const box = new oc.Bnd_Box_1();
    oc.BRepBndLib.Add(shape, box, false);
    const low = box.CornerMin();
    const high = box.CornerMax();
    const found = {
      min: { x: low.X(), y: low.Y(), z: low.Z() },
      max: { x: high.X(), y: high.Y(), z: high.Z() },
    };
    low.delete?.();
    high.delete?.();
    box.delete?.();
    return found;
  }

  /** Whether two boxes meet or come within `gap` of meeting. */
  function near(a: Box, b: Box, gap: number): boolean {
    return (
      a.min.x <= b.max.x + gap &&
      b.min.x <= a.max.x + gap &&
      a.min.y <= b.max.y + gap &&
      b.min.y <= a.max.y + gap &&
      a.min.z <= b.max.z + gap &&
      b.min.z <= a.max.z + gap
    );
  }

  function placed(shape: Shape, place: Placement, feature: string): Shape {
    const trsf = new oc.gp_Trsf_1();
    const parts: { delete?: () => void }[] = [trsf];
    if (place.kind === 'move') {
      const vector = new oc.gp_Vec_4(place.by.x, place.by.y, place.by.z);
      parts.push(vector);
      trsf.SetTranslation_1(vector);
    } else {
      const point = new oc.gp_Pnt_3(place.origin.x, place.origin.y, place.origin.z);
      const direction = new oc.gp_Dir_4(place.axis.x, place.axis.y, place.axis.z);
      const axis = new oc.gp_Ax1_2(point, direction);
      parts.push(point, direction, axis);
      trsf.SetRotation_1(axis, place.radians);
    }
    // Copied, not located, even for the copy that stays where it is: a shape
    // carrying its placement in a location is one the booleans and sewing
    // misread, and every copy is then the pattern's own to free.
    const maker = new oc.BRepBuilderAPI_Transform_2(shape, trsf, true);
    try {
      return kernelCall(feature, 'this shape could not be copied into place', () => {
        if (!maker.IsDone()) throw new Error('the kernel did not finish the transform');
        return maker.Shape() as Shape;
      });
    } finally {
      maker.delete?.();
      for (const part of parts) part.delete?.();
    }
  }

  /**
   * The copies as one body. Solids that touch or overlap are fused, since a
   * compound of overlapping solids is one the booleans misread; copies apart
   * are gathered as they are, which costs nothing and is what they already
   * are. Sheets are gathered either way. Takes ownership of `copies`.
   */
  function joined(copies: Shape[], form: 'solid' | 'sheet', each: number, feature: string): Shape {
    if (copies.length === 1) return copies[0]!;
    const boxes = copies.map(boxOf);
    const span = Math.max(
      ...boxes.map((box) => Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z)),
    );
    const gap = Math.max(1e-7, span * 1e-7);
    let meet = false;
    for (let a = 0; a < boxes.length && !meet; a++) {
      for (let b = a + 1; b < boxes.length && !meet; b++) meet = near(boxes[a]!, boxes[b]!, gap);
    }

    if (form === 'sheet' || !meet) {
      const whole = compoundOf(oc, copies);
      // The compound holds the copies now; their own wrappers are let go of.
      for (const copy of copies) copy.delete?.();
      // Apart, nothing is shared: the whole is exactly so many of one.
      if (form === 'solid') {
        const total = measure(whole, 'solid');
        const expected = each * copies.length;
        if (Math.abs(total - expected) > Math.max(1e-6, expected * 1e-6)) {
          whole.delete?.();
          throw new Error(`${feature} made a body of the wrong size — the kernel misbuilt it`);
        }
      }
      return whole;
    }

    let result: Shape = copies[0]!;
    for (const copy of copies.slice(1)) {
      const fuse = new oc.BRepAlgoAPI_Fuse_3(result, copy);
      kernelCall(feature, 'the copies could not be joined', () => fuse.Build());
      const done = fuse.IsDone();
      const next: Shape | null = done ? fuse.Shape() : null;
      fuse.delete?.();
      result.delete?.();
      copy.delete?.();
      if (next === null) throw new Error(`${feature} could not join the copies where they meet`);
      result = next;
    }
    result = withoutSeams(oc, result);

    // Fused, the whole is no larger than the copies laid apart and no smaller
    // than one of them. The kernel says nothing when it gets this wrong.
    const total = measure(result, 'solid');
    const most = each * copies.length;
    const tolerance = Math.max(1e-6, most * 1e-6);
    if (solidCount(result) === 0 || total < each - tolerance || total > most + tolerance) {
      result.delete?.();
      throw new Error(`${feature} made a body of the wrong size — the kernel misbuilt it`);
    }
    return result;
  }

  /** The body read off `body`, copied to every place, as one; then combined as asked. */
  function pattern(feature: string, inputs: Record<string, Value>, places: Placement[]): Value {
    if (places.length > MOST_COPIES) {
      throw new Error(`${feature} would make ${places.length} copies — at most ${MOST_COPIES}`);
    }
    if (inputs.body === undefined || inputs.body === null) {
      throw new Error(`${feature} needs a body to repeat — wire one into Body`);
    }
    const operation = asPatternOperation(inputs.operation ?? null);
    const source = shapeOf(inputs.body, 'body');
    const form = formOf(oc, source);
    if (form === 'other') throw new Error(`${feature} needs a solid or a surface`);
    if (operation !== 'New body') requireSolid(oc, source, operation);

    const each = measure(source, form);
    const copies: Shape[] = [];
    try {
      for (const place of places) {
        const copy = placed(source, place, feature);
        copies.push(copy);
        // A copy is the same size as what it copies, or the kernel misbuilt it.
        const amount = measure(copy, form);
        if (!(amount > 0) || Math.abs(amount - each) > Math.max(1e-6, Math.abs(each) * 1e-6)) {
          throw new Error(`${feature} made a copy of the wrong size — the kernel misbuilt it`);
        }
      }
    } catch (thrown) {
      for (const copy of copies) copy.delete?.();
      throw thrown;
    }

    const whole = joined(copies, form, each, feature);
    if (operation === 'New body') return geometry(whole);
    try {
      return geometry(combineWithTarget(oc, operation, whole, inputs.target ?? null));
    } finally {
      whole.delete?.();
    }
  }

  const rectangular: NodeDefinition = {
    ...rectangularPatternSchema,
    evaluate(inputs) {
      const plane = asPlane(inputs.plane ?? WORLD_XY, 'plane');
      const xCount = asCount(inputs.xCount ?? null, 'X count');
      const yCount = asCount(inputs.yCount ?? null, 'Y count');
      const xSpacing = asNumber(inputs.xSpacing ?? null, 'X spacing');
      const ySpacing = asNumber(inputs.ySpacing ?? null, 'Y spacing');
      // Copies on top of one another are no pattern, and fuse into one.
      if (xCount > 1 && xSpacing === 0) throw new Error('X spacing must be non-zero to make more than one');
      if (yCount > 1 && ySpacing === 0) throw new Error('Y spacing must be non-zero to make more than one');
      const places = gridPlacements(plane.xAxis, planeYAxis(plane), xCount, xSpacing, yCount, ySpacing);
      return { result: pattern('Rectangular Pattern', inputs, places) };
    },
  };

  const circular: NodeDefinition = {
    ...circularPatternSchema,
    evaluate(inputs) {
      const count = asCount(inputs.count ?? null, 'Count');
      const angle = asNumber(inputs.angle ?? null, 'angle');
      if (angle === 0 && count > 1) throw new Error('Angle must be non-zero to make more than one');
      if (Math.abs(angle) > 360) throw new Error('Angle must be at most 360°, either way');
      const choice = typeof inputs.axis === 'string' && inputs.axis !== '' ? inputs.axis : 'Z axis';
      if (!(PATTERN_AXES as readonly string[]).includes(choice)) {
        throw new Error(`Axis must be one of ${PATTERN_AXES.join(', ')}`);
      }
      const world = WORLD_AXES[choice];
      const plane = world === undefined ? asPlane(inputs.plane ?? WORLD_XY, 'plane') : null;
      const origin = plane?.origin ?? { x: 0, y: 0, z: 0 };
      const axis = plane?.normal ?? world!;
      const places: Placement[] = turnAngles(count, angle).map((degrees) => ({
        kind: 'turn',
        origin,
        axis,
        radians: (degrees * Math.PI) / 180,
      }));
      return { result: pattern('Circular Pattern', inputs, places) };
    },
  };

  return [rectangular, circular];
}
