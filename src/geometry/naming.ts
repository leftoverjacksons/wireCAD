import type { FaceName, GeometryRef } from '../core/types.js';
import type { OpenCascadeInstance, Shape, Tessellation } from './kernel.js';
import { tessellate } from './kernel.js';

/**
 * Naming faces by where they came from (`docs/naming.md`).
 *
 * A face is named by the operation that made it and what it was made from; a
 * face an operation only trims, moves or merges keeps the names it had. So a
 * name depends on the graph and not on its numbers, and survives a rotation
 * as readily as a change of dimension. Nothing here looks at geometry to name
 * anything, except where the kernel reports no history (merging faces), and
 * there only to ask which face contains which.
 */

// The grammar. Node ids and entity ids hold no brackets or commas, so these
// read back unambiguously.
export const entityName = (sketch: string, entity: string | number): string => `${sketch}:${entity}`;
export const sideName = (node: string, edge: string): string => `side(${node},${edge})`;
export const startName = (node: string, region: string): string => `start(${node},${region})`;
export const endName = (node: string, region: string): string => `end(${node},${region})`;

/** The largest bound a hash code is asked for in; any bound works, as long as it is always the same. */
const HASH_BOUND = 2147483647;

/** What an operation says about where the faces it was given went. */
export interface History {
  Modified(shape: Shape): Shape;
  IsDeleted(shape: Shape): boolean;
}

/** Shapes found by identity, through their hash codes, rather than by comparing each with each. */
export class ShapeIndex {
  private readonly buckets = new Map<number, number[]>();

  constructor(private readonly shapes: readonly Shape[]) {
    shapes.forEach((shape, index) => {
      const code = shape.HashCode(HASH_BOUND) as number;
      const bucket = this.buckets.get(code);
      if (bucket === undefined) this.buckets.set(code, [index]);
      else bucket.push(index);
    });
  }

  /** The index of the shape that is this one, or -1. A hash code alone only says it might be. */
  find(shape: Shape): number {
    const bucket = this.buckets.get(shape.HashCode(HASH_BOUND) as number) ?? [];
    return bucket.find((index) => this.shapes[index]!.IsSame(shape)) ?? -1;
  }
}

/**
 * Each sub-shape of the kind once. The explorer visits a shared edge once for
 * every face it bounds, so a cube's edges would otherwise come back doubled.
 */
export function uniqueOf(oc: OpenCascadeInstance, shape: Shape, kind: unknown): Shape[] {
  const found: Shape[] = [];
  const codes = new Map<number, Shape[]>();
  const explorer = new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; explorer.More(); explorer.Next()) {
    const current: Shape = explorer.Current();
    const code = current.HashCode(HASH_BOUND) as number;
    const seen = codes.get(code) ?? [];
    if (seen.some((other) => other.IsSame(current))) {
      current.delete?.();
      continue;
    }
    seen.push(current);
    codes.set(code, seen);
    found.push(current);
  }
  explorer.delete();
  return found;
}

/** The kernel's lists have no iterator bound, so they are emptied: as copies, since `RemoveFirst` frees what `First_1` handed back. */
function drain(list: Shape): Shape[] {
  const items: Shape[] = [];
  while (list.Size() > 0) {
    items.push(list.First_1().Reversed());
    list.RemoveFirst();
  }
  return items;
}

function sorted(names: Iterable<string>): string[] {
  return [...new Set(names)].sort();
}

/**
 * Every face of `result`, named: a face of the input keeps its names in what
 * the operation made of it, a face it deleted takes them away with it, and
 * `made` names the faces the operation made itself. A face of the result
 * nothing accounts for comes back with no names, so a gap shows rather than
 * being papered over.
 */
export function carryNames(
  oc: OpenCascadeInstance,
  history: History,
  named: readonly FaceName[],
  result: Shape,
  made: readonly FaceName[] = [],
): FaceName[] {
  const faces = uniqueOf(oc, result, oc.TopAbs_ShapeEnum.TopAbs_FACE);
  const index = new ShapeIndex(faces);
  const names = faces.map(() => new Set<string>());
  const give = (face: Shape, list: readonly string[]) => {
    const at = index.find(face);
    if (at >= 0) for (const name of list) names[at]!.add(name);
  };

  for (const { face, names: list } of named) {
    const input = face as Shape;
    if (history.IsDeleted(input)) continue;
    const images = drain(history.Modified(input));
    // No image: untouched, so in the result as itself, if it is there at all.
    if (images.length === 0) give(input, list);
    for (const image of images) {
      give(image, list);
      image.delete?.();
    }
  }
  for (const { face, names: list } of made) give(face as Shape, list);

  return faces.map((face, at) => ({ face, names: sorted(names[at]!) }));
}

/** The names on a body, or none for a body made by an operation that does not name yet. */
export function faceNamesOf(value: GeometryRef | null | undefined): readonly FaceName[] {
  return value?.faceNames ?? [];
}

/** How far, in millimetres, a point from a face's mesh may lie from the face it was taken from. */
const MESH_DEFLECTION = 0.01;

/**
 * Names carried through `ShapeUpgrade_UnifySameDomain`, which merges faces
 * lying in one surface and reports none of it in this build
 * (`history.kernel.test.ts`). A face left alone is in the result as itself.
 * A merged one is found by containment: a point inside it lies on, and
 * inside, exactly the face it became part of. Both questions are needed,
 * because the classifier projects the point onto a face's surface before it
 * answers: asked alone, the centre of a box's top is inside its bottom.
 */
export function namesThroughMerge(
  oc: OpenCascadeInstance,
  named: readonly FaceName[],
  after: Shape,
): FaceName[] {
  const faces = uniqueOf(oc, after, oc.TopAbs_ShapeEnum.TopAbs_FACE);
  const index = new ShapeIndex(faces);
  const names = faces.map(() => new Set<string>());

  const IN = oc.TopAbs_State.TopAbs_IN;

  for (const { face, names: list } of named) {
    const kept = index.find(face as Shape);
    if (kept >= 0) {
      for (const name of list) names[kept]!.add(name);
      continue;
    }

    const point = pointInside(oc, face as Shape);
    if (point === null) continue;

    const pnt = new oc.gp_Pnt_3(point[0], point[1], point[2]);
    const vertex = new oc.BRepBuilderAPI_MakeVertex(pnt).Vertex();
    let best = -1;
    let bestDistance = MESH_DEFLECTION * 4;
    faces.forEach((candidate, at) => {
      const distance = new oc.BRepExtrema_DistShapeShape_2(
        vertex,
        candidate,
        oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
        oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
      );
      const gap = distance.IsDone() ? (distance.Value() as number) : Infinity;
      distance.delete();
      if (gap >= bestDistance) return;
      const classifier = new oc.BRepClass_FaceClassifier_4(oc.TopoDS.Face_1(candidate), pnt, 1e-6);
      const inside = classifier.State() === IN;
      classifier.delete();
      if (!inside) return;
      best = at;
      bestDistance = gap;
    });
    vertex.delete?.();
    pnt.delete();
    if (best >= 0) for (const name of list) names[best]!.add(name);
  }

  return faces.map((face, at) => ({ face, names: sorted(names[at]!) }));
}

/**
 * A point strictly inside a face, from a mesh of a copy of it. Meshing the face
 * itself would leave that mesh on it, and on every body sharing it: the
 * viewport would then draw the finer mesh, and measure it.
 */
function pointInside(oc: OpenCascadeInstance, face: Shape): [number, number, number] | null {
  const copier = new oc.BRepBuilderAPI_Copy_2(face, true, false);
  const copy = copier.Shape();
  copier.delete();
  const mesh = tessellate(oc, copy, MESH_DEFLECTION, 0.3);
  const point = interiorPoint(mesh, 0);
  for (const handle of [...mesh.faceHandles, ...mesh.edgeHandles]) handle.delete?.();
  copy.delete?.();
  return point;
}

/**
 * The centroid of a face's largest triangle: inside the face, since its mesh
 * covers it and nothing else, and further from its edges than a smaller
 * triangle's would be.
 */
function interiorPoint(
  tessellation: ReturnType<typeof tessellate>,
  faceIndex: number,
): [number, number, number] | null {
  if (faceIndex < 0) return null;
  const { faces, positions, indices } = tessellation.mesh;
  const info = faces[faceIndex];
  if (info === undefined || info.triangleCount === 0) return null;
  let best: [number, number, number] | null = null;
  let bestArea = -1;
  for (let t = info.triangleStart; t < info.triangleStart + info.triangleCount; t++) {
    const corner = (k: number) => {
      const i = indices[t * 3 + k]! * 3;
      return [positions[i]!, positions[i + 1]!, positions[i + 2]!] as const;
    };
    const [a, b, c] = [corner(0), corner(1), corner(2)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const area = Math.hypot(
      u[1]! * v[2]! - u[2]! * v[1]!,
      u[2]! * v[0]! - u[0]! * v[2]!,
      u[0]! * v[1]! - u[1]! * v[0]!,
    );
    if (area <= bestArea) continue;
    bestArea = area;
    best = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
  }
  return best;
}

/** What a face is called where one name is shown: its first, or a mark that it has none. */
export function faceLabel(names: readonly string[]): string {
  return names[0] ?? '?';
}

export interface EdgeName {
  readonly edge: Shape;
  /** The faces either side, by name, in order: `{a|b}`. */
  readonly name: string;
}

/**
 * Every edge of the body, named by the two faces it runs between. A seam,
 * where a face meets itself, is named by that face twice. Edges that two
 * faces share more than once carry the same name here: telling them apart is
 * the reference's work, not the name's (`docs/naming.md`, *Telling pieces
 * apart*).
 */
export function edgeNamesOf(oc: OpenCascadeInstance, shape: Shape, faces: readonly FaceName[]): EdgeName[] {
  const edges = uniqueOf(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE);
  const index = new ShapeIndex(edges);
  const sides = edges.map(() => [] as string[]);
  for (const { face, names } of faces) {
    for (const edge of uniqueOf(oc, face as Shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
      const at = index.find(edge);
      if (at >= 0) sides[at]!.push(faceLabel(names));
      edge.delete?.();
    }
  }
  return edges.map((edge, at) => {
    const either = sides[at]!.sort();
    // A seam is one face on both sides, though walking the face meets it once.
    const pair = either.length === 1 ? [either[0]!, either[0]!] : either;
    return { edge, name: `{${pair.join('|')}}` };
  });
}

/** For an operation that only makes faces and carries none: nothing was modified or deleted. */
const NO_HISTORY: History = {
  Modified: (_shape: Shape) => ({ Size: () => 0 }) as unknown as Shape,
  IsDeleted: () => false,
};

/** What a sweep reports about what it made. */
export interface SweepHistory {
  Generated(shape: Shape): Shape;
  FirstShape_2(shape: Shape): Shape;
  LastShape_2(shape: Shape): Shape;
}

/**
 * The faces of an extrusion or revolution, named: each side after the profile
 * edge that swept it, and each end after the region of the profile it caps.
 * `parts` are what was swept — faces for a solid, wires for a surface, which
 * has no ends. A profile that does not say where its edges came from gives
 * nothing to name by, and gets no names.
 */
export function sweepNames(
  oc: OpenCascadeInstance,
  sweep: SweepHistory,
  node: string,
  profile: GeometryRef,
  parts: readonly Shape[],
  result: Shape,
  capped: boolean,
): FaceName[] | undefined {
  const edges = profile.sketchEdges ?? [];
  if (edges.length === 0) return undefined;

  // Only edges that were swept are asked about. A sweep asked what it made
  // from an edge it was never given — a loose line beside the outline, an
  // axis — looks for it where it is not, and this build cannot report that.
  const swept = parts.flatMap((part) => uniqueOf(oc, part, oc.TopAbs_ShapeEnum.TopAbs_EDGE));
  const sweptIndex = new ShapeIndex(swept);
  const made: FaceName[] = [];
  const unreported: { edge: Shape; name: string }[] = [];
  for (const { edge, name } of edges) {
    if (sweptIndex.find(edge as Shape) < 0) continue;
    const generated = drain(sweep.Generated(edge as Shape));
    if (generated.length === 0) unreported.push({ edge: edge as Shape, name });
    for (const face of generated) made.push({ face, names: [sideName(node, name)] });
  }
  for (const { edge, name } of unreported) {
    const face = faceThrough(oc, result, edge, made);
    if (face !== null) made.push({ face, names: [sideName(node, name)] });
  }
  for (const edge of swept) edge.delete?.();
  if (capped) {
    for (const part of parts) {
      const region = regionName(oc, part, profile);
      for (const [cap, naming] of [
        [sweep.FirstShape_2(part), startName],
        [sweep.LastShape_2(part), endName],
      ] as const) {
        for (const face of uniqueOf(oc, cap, oc.TopAbs_ShapeEnum.TopAbs_FACE)) {
          made.push({ face, names: [naming(node, region)] });
        }
      }
    }
  }

  const named = carryNames(oc, NO_HISTORY, [], result, made);
  for (const { face } of made) (face as Shape).delete?.();
  return named;
}

/**
 * A region of a profile, by the first-drawn entity on its outer loop: the same
 * while that line exists, whatever holes come and go inside it.
 */
function regionName(oc: OpenCascadeInstance, face: Shape, profile: GeometryRef): string {
  const outer = oc.BRepTools.OuterWire(oc.TopoDS.Face_1(face));
  let best: { name: string; order: number } | null = null;
  for (const edge of uniqueOf(oc, outer, oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
    for (const entry of profile.sketchEdges ?? []) {
      if (!(entry.edge as Shape).IsSame(edge)) continue;
      if (best === null || entry.order < best.order) best = entry;
    }
    edge.delete?.();
  }
  outer.delete?.();
  return best?.name ?? '?';
}

/**
 * The one face of `shape`, not already named, that an edge runs through the
 * middle of; null if there is not exactly one. A whole turn reports nothing
 * generated from an edge square to its axis (`history.kernel.test.ts`), but
 * the face it made — a flat ring, a disc — still holds the edge: the profile
 * is where the turn starts and ends.
 */
function faceThrough(oc: OpenCascadeInstance, shape: Shape, edge: Shape, named: readonly FaceName[]): Shape | null {
  const curve = new oc.BRepAdaptor_Curve_2(oc.TopoDS.Edge_1(edge));
  const pnt = curve.Value((curve.FirstParameter() + curve.LastParameter()) / 2);
  curve.delete();
  const vertex = new oc.BRepBuilderAPI_MakeVertex(pnt).Vertex();
  const taken = new ShapeIndex(named.map(({ face }) => face as Shape));
  const IN = oc.TopAbs_State.TopAbs_IN;
  const found: Shape[] = [];
  for (const face of uniqueOf(oc, shape, oc.TopAbs_ShapeEnum.TopAbs_FACE)) {
    let holds = false;
    if (taken.find(face) < 0) {
      const distance = new oc.BRepExtrema_DistShapeShape_2(
        vertex,
        face,
        oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
        oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
      );
      const gap = distance.IsDone() ? (distance.Value() as number) : Infinity;
      distance.delete();
      if (gap < 1e-6) {
        const classifier = new oc.BRepClass_FaceClassifier_4(oc.TopoDS.Face_1(face), pnt, 1e-6);
        holds = classifier.State() === IN;
        classifier.delete();
      }
    }
    if (holds) found.push(face);
    else face.delete?.();
  }
  vertex.delete?.();
  pnt.delete();
  if (found.length === 1) return found[0]!;
  for (const face of found) face.delete?.();
  return null;
}

/**
 * Puts the body's names on its mesh: each face's names, and the names either
 * side of each edge. What lets the interface record a name for what was
 * clicked, and an operation find it again, by the same rule. A body with no
 * names leaves the mesh as it was, and references on it stay geometric.
 */
export function nameMesh(oc: OpenCascadeInstance, tessellation: Tessellation, named: readonly FaceName[]): void {
  if (named.length === 0) return;
  const { mesh, faceHandles, edgeHandles } = tessellation;
  const byFace = new ShapeIndex(named.map(({ face }) => face as Shape));
  faceHandles.forEach((handle, at) => {
    const info = mesh.faces[at];
    if (info !== undefined) mesh.faces[at] = { ...info, names: named[byFace.find(handle)]?.names ?? [] };
  });

  const byEdge = new ShapeIndex(edgeHandles);
  const sides = edgeHandles.map(() => [] as (readonly string[])[]);
  for (const { face, names } of named) {
    for (const edge of uniqueOf(oc, face as Shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE)) {
      const at = byEdge.find(edge);
      if (at >= 0) sides[at]!.push(names);
      edge.delete?.();
    }
  }
  sides.forEach((either, at) => {
    const info = mesh.edges[at];
    if (info === undefined || either.length === 0) return;
    const pair: [readonly string[], readonly string[]] = [either[0]!, either[1] ?? either[0]!];
    mesh.edges[at] = { ...info, sides: pair };
  });
}
