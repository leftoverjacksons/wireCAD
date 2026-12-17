import type { FaceName, NodeDefinition, NodeSchema, Vec3 } from '../core/types.js';
import { nameMesh } from '../geometry/naming.js';
import type { RefEntry } from '../core/lists.js';
import type { EdgeInfo, OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { tessellate } from '../geometry/kernel.js';
import { asList } from './coerce.js';

/** Seven numbers per edge: fraction x/y/z, direction x/y/z, length. */
export const EDGE_STRIDE = 7;

export interface EdgeRef {
  /**
   * The faces either side, by name (`{a|b}`, `docs/naming.md`): what the edge
   * is found by, where the body is named. The numbers are then only a hint,
   * used to tell apart edges that share the name.
   */
  name?: string;
  fraction: Vec3;
  direction: Vec3;
  length: number;
}



/**
 * A stored selection of edges. It holds no kernel handles — those cannot outlive
 * the shape they came from — only the descriptors, which the operation using
 * them re-resolves against its own input on every solve.
 */
export const edgeSelectionSchema: NodeSchema = {
  type: 'edge.selection',
  label: 'Edge Selection',
  category: 'Select',
  inputs: [{ id: 'refs', label: 'Edges', type: 'edges', default: [] }],
  outputs: [{ id: 'edges', label: 'Edges', type: 'edges' }],
};

/** Four numbers per face: the direction it faces, and its rank among those facing that way. */
export const FACE_STRIDE = 4;

/**
 * A stored set of faces, as the normal-and-rank references a face plane uses.
 * What a shell leaves open, brought out of the shell to be seen or wired
 * elsewhere; folded back, the shell holds the same numbers itself.
 */
export const faceSelectionSchema: NodeSchema = {
  type: 'face.selection',
  label: 'Face Selection',
  category: 'Select',
  inputs: [{ id: 'refs', label: 'Faces', type: 'faces', default: [] }],
  outputs: [{ id: 'faces', label: 'Faces', type: 'faces' }],
};

export const edgeSchemas: readonly NodeSchema[] = [edgeSelectionSchema, faceSelectionSchema];

/** Numbers off a port, checked to be whole face references: four each, a direction and a rank. */
export function readFaceRefs(value: unknown, portId: string): number[] {
  const raw = asList((value ?? []) as never, portId);
  if (raw.length % FACE_STRIDE !== 0) {
    throw new Error('Faces are four numbers each: a direction and a rank');
  }
  return raw.map((entry, index) => {
    if (typeof entry !== 'number' || Number.isNaN(entry)) {
      throw new Error(`Face value ${index} is not a number`);
    }
    return entry;
  });
}

export function packEdgeRefs(refs: readonly EdgeRef[]): RefEntry[] {
  const packed: RefEntry[] = [];
  for (const ref of refs) {
    if (ref.name !== undefined) packed.push(ref.name);
    packed.push(
      ref.fraction.x,
      ref.fraction.y,
      ref.fraction.z,
      ref.direction.x,
      ref.direction.y,
      ref.direction.z,
      ref.length,
    );
  }
  return packed;
}

export function unpackEdgeRefs(values: readonly RefEntry[]): EdgeRef[] {
  const refs: EdgeRef[] = [];
  let i = 0;
  while (i < values.length) {
    const name = typeof values[i] === 'string' ? (values[i++] as string) : undefined;
    const numbers = values.slice(i, i + EDGE_STRIDE);
    if (numbers.length < EDGE_STRIDE || numbers.some((entry) => typeof entry !== 'number')) {
      throw new Error(`An edge selection needs ${EDGE_STRIDE} numbers per edge, after its name if it has one`);
    }
    const n = numbers as number[];
    refs.push({
      ...(name === undefined ? {} : { name }),
      fraction: { x: n[0]!, y: n[1]!, z: n[2]! },
      direction: { x: n[3]!, y: n[4]!, z: n[5]! },
      length: n[6]!,
    });
    i += EDGE_STRIDE;
  }
  return refs;
}

/** How many edges a stored list holds. */
export function edgeRefCount(values: readonly RefEntry[]): number {
  return Math.floor(values.filter((entry) => typeof entry === 'number').length / EDGE_STRIDE);
}

export function edgeRefOf(edge: EdgeInfo): EdgeRef {
  return { fraction: edge.fraction, direction: edge.direction, length: edge.length };
}

/** What a click on this edge records: its name, where the body names it, and where it is. */
export function pickedEdgeRef(edge: EdgeInfo): EdgeRef {
  const name = edgeNameOf(edge);
  return { ...(name === undefined ? {} : { name }), ...edgeRefOf(edge) };
}

/**
 * An edge's name: the faces either side, each by its first name, in order.
 * None where a side has no name, as on a face an unnamed body brought in.
 */
export function edgeNameOf(edge: EdgeInfo): string | undefined {
  const [a, b] = edge.sides ?? [[], []];
  if (a[0] === undefined || b[0] === undefined) return undefined;
  return `{${[a[0], b[0]].sort().join('|')}}`;
}

/** The two face names in `{a|b}`, split at the bar outside any brackets; null if it is not one. */
export function splitEdgeName(name: string): [string, string] | null {
  if (!name.startsWith('{') || !name.endsWith('}')) return null;
  const inner = name.slice(1, -1);
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === '|' && depth === 0) return [inner.slice(0, i), inner.slice(i + 1)];
  }
  return null;
}

/** Whether an edge runs between faces with these two names, either way round. */
function runsBetween(edge: EdgeInfo, [a, b]: readonly [string, string]): boolean {
  if (edge.sides === undefined) return false;
  const [one, two] = edge.sides;
  return (one.includes(a) && two.includes(b)) || (one.includes(b) && two.includes(a));
}

/** Numbers and names straight off a port, validated into edge references. */
export function readEdgeRefs(value: unknown, portId: string): EdgeRef[] {
  const raw = asList((value ?? []) as never, portId);
  const entries = raw.map((entry, index) => {
    if (typeof entry === 'string') return entry;
    if (typeof entry !== 'number' || Number.isNaN(entry)) {
      throw new Error(`Edge value ${index} is neither a name nor a number`);
    }
    return entry;
  });
  return unpackEdgeRefs(entries);
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function isZero(v: Vec3): boolean {
  return Math.hypot(v.x, v.y, v.z) < 1e-9;
}

/**
 * How far apart two edges sit in bounding-box space. Because both sides are
 * fractions rather than millimetres, resizing the body leaves the score alone,
 * which is the whole point of storing it this way.
 */
function score(ref: EdgeRef, candidate: EdgeInfo): number {
  const dx = ref.fraction.x - candidate.fraction.x;
  const dy = ref.fraction.y - candidate.fraction.y;
  const dz = ref.fraction.z - candidate.fraction.z;
  return Math.hypot(dx, dy, dz);
}

/** Beyond this the nearest edge is a different edge, not a moved one. */
const MATCH_TOLERANCE = 0.2;
/** Below this the candidate points a different way and is not the same edge. */
const DIRECTION_AGREEMENT = 0.8;

/**
 * Which edge each reference points at, by index into `edges`, or -1 for a
 * reference that nothing on this shape answers to.
 *
 * Kept apart from the kernel so the same matching can run on a tessellated body
 * the main thread already has — what a selection refers to is a question the
 * interface asks as often as the evaluator does.
 */
export function matchEdgeRefs(
  edges: readonly EdgeInfo[],
  refs: readonly EdgeRef[],
): number[] {
  return refs.map((ref) => {
    const found = matchEdgeRef(edges, ref);
    return found.kind === 'found' ? found.index : -1;
  });
}

export type EdgeMatch =
  | { kind: 'found'; index: number }
  | { kind: 'lost' }
  /** Several edges have the name, and where it was picked does not tell which. */
  | { kind: 'ambiguous'; count: number };

/**
 * The edge a reference means. By name where both the reference and the body
 * have names: the name decides, and where several edges share it, the numbers
 * pick among those alone, never outside them. Otherwise by the numbers, as
 * every reference was found before bodies were named.
 */
export function matchEdgeRef(edges: readonly EdgeInfo[], ref: EdgeRef): EdgeMatch {
  const pair = ref.name === undefined ? null : splitEdgeName(ref.name);
  if (pair !== null && edges.some((edge) => edge.sides !== undefined)) {
    const named = [...edges.keys()].filter((index) => runsBetween(edges[index]!, pair));
    if (named.length === 0) return { kind: 'lost' };
    if (named.length === 1) return { kind: 'found', index: named[0]! };
    const index = nearest(edges, ref, named);
    return index < 0 ? { kind: 'ambiguous', count: named.length } : { kind: 'found', index };
  }
  const index = nearest(edges, ref, [...edges.keys()]);
  return index < 0 ? { kind: 'lost' } : { kind: 'found', index };
}

/** The candidate the numbers point at, or -1 when none is close enough to be the same edge. */
function nearest(edges: readonly EdgeInfo[], ref: EdgeRef, candidates: readonly number[]): number {
  let best = -1;
  let bestScore = Infinity;

  for (const candidate of candidates) {
    const info = edges[candidate]!;
    // A straight edge that has turned to point elsewhere is a different edge.
    if (
      !isZero(ref.direction) &&
      !isZero(info.direction) &&
      Math.abs(dot(ref.direction, info.direction)) < DIRECTION_AGREEMENT
    ) {
      continue;
    }

    const distance = score(ref, info);
    if (distance < bestScore) {
      bestScore = distance;
      best = candidate;
    }
  }

  return bestScore > MATCH_TOLERANCE ? -1 : best;
}

export function resolveEdgeRefs(
  oc: OpenCascadeInstance,
  shape: Shape,
  refs: readonly EdgeRef[],
  faceNames: readonly FaceName[] = [],
): Shape[] {
  const tessellation = tessellate(oc, shape, 1.0, 0.6);
  nameMesh(oc, tessellation, faceNames);
  const { mesh, edgeHandles } = tessellation;
  if (mesh.edges.length === 0) throw new Error('That shape has no edges');

  const resolved: Shape[] = [];
  for (const [index, ref] of refs.entries()) {
    const found = matchEdgeRef(mesh.edges, ref);
    const which = `Edge ${index + 1} of the selection${ref.name === undefined ? '' : `, ${ref.name},`}`;
    if (found.kind === 'ambiguous') {
      throw new Error(`${which} names ${found.count} edges, and where it was picked does not say which — pick it again`);
    }
    if (found.kind === 'lost') {
      throw new Error(
        ref.name !== undefined && mesh.edges.some((edge) => edge.sides !== undefined)
          ? `${which} is no longer on this body: one of the faces it ran between has gone`
          : `${which} is no longer on this shape — ` +
              'it was removed, or the model moved too far for it to be recognised',
      );
    }
    const matched = found.index;

    const handle = edgeHandles[matched];
    if (handle === undefined) throw new Error(`Could not resolve edge ${index + 1}`);
    if (!resolved.some((seen) => seen.IsSame(handle))) resolved.push(handle);
  }

  return resolved;
}

export function createEdgeNodes(_oc: OpenCascadeInstance): NodeDefinition[] {
  const selection: NodeDefinition = {
    ...edgeSelectionSchema,
    evaluate(inputs) {
      // Validated here so a malformed selection is reported on the node holding
      // it rather than on whatever consumes it later.
      const refs = readEdgeRefs(inputs.refs ?? [], 'refs');
      return { edges: packEdgeRefs(refs) };
    },
  };

  const faces: NodeDefinition = {
    ...faceSelectionSchema,
    evaluate(inputs) {
      return { faces: readFaceRefs(inputs.refs ?? [], 'refs') };
    },
  };

  return [selection, faces];
}
