import { LruCache } from '../core/cache.js';
import { Evaluator, type NodeResult } from '../core/evaluator.js';
import { Graph } from '../core/graph.js';
import type { NodeRegistry } from '../core/registry.js';
import type { NodeId, Vec3 } from '../core/types.js';
import type { EdgeInfo, OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { disposeCacheEntry, isGeometry, tessellate } from '../geometry/kernel.js';
import { createKernelRegistry } from '../nodes/kernel-nodes.js';
import { loadTestKernel } from './kernel.js';

export interface Extent {
  min: Vec3;
  max: Vec3;
}

/**
 * A document evaluated on the real kernel, read the way a test wants it.
 *
 * Volumes come from the kernel's mass properties, not from a mesh: exact, so a
 * test can hold geometry to a tolerance a tessellated solid could not meet.
 * Evaluation goes through the same evaluator and cache as the worker, so
 * changing an input and evaluating again re-uses what did not change.
 */
export class KernelModel {
  readonly graph: Graph;
  private readonly evaluator: Evaluator;
  private results: ReadonlyMap<NodeId, NodeResult> | null = null;

  constructor(
    readonly oc: OpenCascadeInstance,
    readonly registry: NodeRegistry,
  ) {
    this.graph = new Graph(registry);
    this.evaluator = new Evaluator(registry, new LruCache(256, disposeCacheEntry));
    // Results read after an edit would otherwise describe the document before
    // it: a node added since would have none, and a changed input no effect.
    this.graph.subscribe(() => {
      this.results = null;
    });
  }

  /**
   * Evaluates the document as it now stands. Reads do this themselves when the
   * document has changed since, so calling it is only ever for clarity.
   */
  evaluate(): this {
    this.results = this.evaluator.evaluate(this.graph).results;
    return this;
  }

  result(id: NodeId): NodeResult {
    if (this.results === null) this.evaluate();
    const result = this.results!.get(id);
    if (result === undefined) throw new Error(`No result for node "${id}"`);
    return result;
  }

  /** The node's error, or null when it evaluated. */
  error(id: NodeId): string | null {
    return this.result(id).error ?? null;
  }

  /** A shape the node made, failing the test by name if it made none. */
  shape(id: NodeId, port?: string): Shape {
    const result = this.result(id);
    if (result.error !== undefined) throw new Error(`Node "${id}" failed: ${result.error}`);
    const chosen = port ?? this.graph.schemaOf(id).outputs[0]!.id;
    const value = result.outputs[chosen];
    if (value === undefined || !isGeometry(value)) {
      throw new Error(`Node "${id}" made no geometry on "${chosen}"`);
    }
    return value.handle as Shape;
  }

  volume(id: NodeId, port?: string): number {
    const props = new this.oc.GProp_GProps_1();
    this.oc.BRepGProp.VolumeProperties_1(this.shape(id, port), props, false, false, false);
    const volume = Math.abs(props.Mass() as number);
    props.delete();
    return volume;
  }

  /**
   * Volume from a fine mesh rather than from the kernel's integration. For
   * bodies with splines in them: the kernel's own measure uses a fixed number
   * of samples an edge, and a spline of several spans on one edge reads up to
   * 1% out. A mesh is a polyhedron inscribed in the true body, so it reads a
   * little low, by less than one part in five thousand at this fineness.
   */
  meshVolume(id: NodeId, port?: string): number {
    const { mesh } = tessellate(this.oc, this.shape(id, port), 0.001, 0.05);
    const p = mesh.positions;
    const ix = mesh.indices;
    let total = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i]! * 3;
      const b = ix[i + 1]! * 3;
      const c = ix[i + 2]! * 3;
      total +=
        p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) -
        p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) +
        p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!);
    }
    return Math.abs(total) / 6;
  }

  /** Total area of the shape's faces. */
  area(id: NodeId, port?: string): number {
    const props = new this.oc.GProp_GProps_1();
    this.oc.BRepGProp.SurfaceProperties_1(this.shape(id, port), props, false, false);
    const area = props.Mass() as number;
    props.delete();
    return area;
  }

  extent(id: NodeId, port?: string): Extent {
    const box = new this.oc.Bnd_Box_1();
    this.oc.BRepBndLib.Add(this.shape(id, port), box, false);
    // The box carries the kernel's tolerance on every side; take it back off.
    box.SetGap(0);
    const lo = box.CornerMin();
    const hi = box.CornerMax();
    const extent = {
      min: { x: lo.X(), y: lo.Y(), z: lo.Z() },
      max: { x: hi.X(), y: hi.Y(), z: hi.Z() },
    };
    lo.delete();
    hi.delete();
    box.delete();
    return extent;
  }

  /** How many faces the body has: a seam left by a combine shows as one too many. */
  faceCount(id: NodeId, port?: string): number {
    const { faceHandles, edgeHandles } = tessellate(this.oc, this.shape(id, port));
    for (const handle of [...faceHandles, ...edgeHandles]) handle.delete?.();
    return faceHandles.length;
  }

  /** The body's edges as the viewport sees them: what an edge reference picks from. */
  edges(id: NodeId, port?: string): EdgeInfo[] {
    const { mesh, faceHandles, edgeHandles } = tessellate(this.oc, this.shape(id, port));
    for (const handle of [...faceHandles, ...edgeHandles]) handle.delete?.();
    return mesh.edges;
  }
}

/** A fresh, empty document on the shared kernel. */
export async function kernelModel(): Promise<KernelModel> {
  const oc = await loadTestKernel();
  return new KernelModel(oc, createKernelRegistry(oc));
}

/**
 * Edges as an Edge Selection node stores them: seven numbers each, the
 * midpoint's place in the bounding box, the direction, and the length.
 */
export function edgeRefs(edges: readonly EdgeInfo[]): number[] {
  return edges.flatMap((e) => [
    e.fraction.x, e.fraction.y, e.fraction.z,
    e.direction.x, e.direction.y, e.direction.z,
    e.length,
  ]);
}
