import type { OpenCascadeInstance, Shape } from './kernel.js';

/**
 * The shape with faces that lie in one surface merged, and edges that run on
 * in one line merged, so a combine leaves no seam where its pieces met.
 *
 * A boolean keeps every face of both operands, split where they touch: a block
 * set flush against a plate's end leaves the top as two faces with a line
 * between them. A modeller would have made one face, and everything that names
 * faces by rank, or counts them, expects one. Takes ownership of `shape`.
 */
export function withoutSeams(oc: OpenCascadeInstance, shape: Shape): Shape {
  const unify = new oc.ShapeUpgrade_UnifySameDomain_2(shape, true, true, false);
  unify.Build();
  const unified: Shape = unify.Shape();
  unify.delete?.();
  // The kernel does not throw when it fails; it hands back nothing. The seams
  // are a blemish, not an error, so the shape as it was is the better answer.
  if (unified.IsNull()) {
    unified.delete?.();
    return shape;
  }
  shape.delete?.();
  return unified;
}
