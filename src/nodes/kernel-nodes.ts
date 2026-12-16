import { NodeRegistry } from '../core/registry.js';
import type { OpenCascadeInstance } from '../geometry/kernel.js';
import { createConstrainedNodes } from './constrained.js';
import { createEdgeNodes } from './edges.js';
import { createFaceNodes } from './face.js';
import { mathNodes } from './math.js';
import { createMirrorNodes } from './mirror.js';
import { createModifyNodes } from './modify.js';
import { createPatternNodes } from './pattern.js';
import { planeNodes } from './plane.js';
import { createRevolveNodes } from './revolve.js';
import { createGeometryNodes } from './solid.js';
import { createSplitNodes } from './split.js';
import { createSurfaceNodes } from './surface.js';

/**
 * Every node the solver can evaluate, bound to a kernel.
 *
 * One list for the worker and the kernel tests alike, so a node added to one
 * cannot be missing from the other.
 */
export function createKernelRegistry(oc: OpenCascadeInstance): NodeRegistry {
  const registry = new NodeRegistry();
  registry.registerAll(mathNodes);
  registry.registerAll(planeNodes);
  registry.registerAll(createGeometryNodes(oc));
  registry.registerAll(createFaceNodes(oc));
  registry.registerAll(createModifyNodes(oc));
  registry.registerAll(createSplitNodes(oc));
  registry.registerAll(createMirrorNodes(oc));
  registry.registerAll(createPatternNodes(oc));
  registry.registerAll(createRevolveNodes(oc));
  registry.registerAll(createSurfaceNodes(oc));
  registry.registerAll(createEdgeNodes(oc));
  registry.registerAll(createConstrainedNodes(oc));
  return registry;
}
