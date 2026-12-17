/// <reference lib="webworker" />
import { LruCache } from '../core/cache.js';
import { bodyOf, type BodyKey } from '../core/body.js';
import { planDisplay } from '../core/display.js';
import { Evaluator } from '../core/evaluator.js';
import { Graph } from '../core/graph.js';
import type { NodeRegistry } from '../core/registry.js';
import type { NodeId, PlaneValue } from '../core/types.js';
import { isPlane } from '../core/types.js';
import { compoundOf } from '../geometry/build.js';
import { probeExtrude } from '../geometry/contact.js';
import { formOf, gathered, profileFaces } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { disposeCacheEntry, isGeometry, loadKernel, tessellate } from '../geometry/kernel.js';
import { faceNamesOf, nameMesh } from '../geometry/naming.js';
import { writeStep } from '../geometry/step.js';
import { writeBinaryStl } from '../geometry/stl.js';
import { createKernelRegistry } from '../nodes/kernel-nodes.js';
import type { EvalResult } from '../core/evaluator.js';
import type {
  ContactAnswer,
  ContactRequest,
  ExportRequest,
  MainToWorker,
  MeshPayload,
  NodeReport,
  SolveRequest,
  WorkerToMain,
} from './protocol.js';

/** Finer than the display mesh: an exported STL is what gets printed. */
const EXPORT_DEFLECTION = 0.02;

let oc: OpenCascadeInstance;
let registry: NodeRegistry;
let evaluator: Evaluator;

/** Hash of the mesh most recently transferred for a node, to avoid re-sending. */
const sentHashes = new Map<BodyKey, string>();
const pending: MainToWorker[] = [];
let ready = false;

function post(message: WorkerToMain, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer);
}

function solve(request: SolveRequest): void {
  const graph = Graph.fromJSON(registry, request.document);

  const solveStart = performance.now();
  const result = evaluator.evaluate(graph);
  const solveMs = performance.now() - solveStart;

  const reports: NodeReport[] = [];
  for (const [nodeId, nodeResult] of result.results) {
    reports.push(
      nodeResult.error === undefined
        ? { nodeId, status: nodeResult.status }
        : { nodeId, status: nodeResult.status, error: nodeResult.error },
    );
  }

  const planes: Record<NodeId, PlaneValue> = {};
  for (const [nodeId, nodeResult] of result.results) {
    for (const value of Object.values(nodeResult.outputs)) {
      if (isPlane(value)) planes[nodeId] = value;
    }
  }

  const visible: BodyKey[] = [];
  const pinnedShown: BodyKey[] = [];
  const rolledBack: BodyKey[] = [];
  const meshes: MeshPayload[] = [];
  const transfer: Transferable[] = [];
  let triangles = 0;
  const meshStart = performance.now();

  // What to draw is decided away from here, where it can be tested without a
  // kernel: this loop's business is turning that answer into triangles.
  const plan = planDisplay(graph, {
    pinned: new Set(request.pinned ?? []),
    rolledBackTo: request.rolledBackTo ?? null,
  });

  for (const [body, shown] of plan) {
    const nodeId = shown.nodeId;
    const nodeResult = result.results.get(nodeId);
    if (nodeResult === undefined) continue;
    if (nodeResult.status === 'error' || nodeResult.status === 'skipped') continue;

    const value = nodeResult.outputs[shown.portId];
    if (value === undefined || !isGeometry(value)) continue;

    visible.push(body);
    if (shown.mode === 'asked') pinnedShown.push(body);
    if (shown.mode === 'outline') rolledBack.push(body);
    if (sentHashes.get(body) === nodeResult.hash) continue;

    const tessellation = tessellate(oc, value.handle as Shape);
    // Named, so a click on it records a name, and a stored name finds its edge.
    nameMesh(oc, tessellation, faceNamesOf(value));
    const { mesh: buffers, faceHandles } = tessellation;
    triangles += buffers.indices.length / 3;
    // The plan knows a body by its port's type; whether it is open or closed
    // is the shape's to say.
    const kind =
      shown.kind === 'solid' && formOf(oc, value.handle as Shape) === 'sheet' ? 'sheet' : shown.kind;

    // Which of the meshed faces are the ones this node made, if it said.
    const made = (value.newFaces ?? []) as Shape[];
    const featureFaces: number[] = [];
    for (const [index, handle] of faceHandles.entries()) {
      if (made.some((face) => handle.IsSame(face))) featureFaces.push(index);
    }

    meshes.push({
      body,
      nodeId,
      portId: shown.portId,
      kind,
      ...buffers,
      featureFaces,
    });
    transfer.push(
      buffers.positions.buffer,
      buffers.normals.buffer,
      buffers.indices.buffer,
      buffers.faceIds.buffer,
      buffers.edgePositions.buffer,
      buffers.edgeIds.buffer,
    );
    sentHashes.set(body, nodeResult.hash);
  }

  // A node that stops being visible must re-send when it returns, because the
  // main thread drops its mesh in the meantime.
  const stillVisible = new Set(visible);
  for (const body of [...sentHashes.keys()]) {
    if (!stillVisible.has(body)) sentHashes.delete(body);
  }

  const contact = request.contact === undefined ? undefined : measureContact(request, graph, result);

  post(
    {
      type: 'solved',
      requestId: request.requestId,
      reports,
      visible,
      pinnedShown,
      rolledBack,
      meshes,
      planes,
      stats: result.stats,
      ...(contact === undefined ? {} : { contact }),
      solveMs,
      meshMs: performance.now() - meshStart,
      triangles,
    },
    transfer,
  );
}

/**
 * Answers for the last few extrusions measured. Dragging a distance asks the
 * same question on every solve, and the answer only changes when the profile,
 * the distance or one of the bodies does — all of which the key holds.
 */
const contactAnswers = new Map<string, ContactAnswer>();

/**
 * What an extrude being set up would run into, and what it would stand on.
 *
 * Asked of the bodies that would be on screen without the extrude itself: a
 * preview cutting a body takes that body's place on screen, and the question
 * is about the body, not about what the preview has already done to it.
 */
function measureContact(
  request: SolveRequest,
  graph: Graph,
  result: EvalResult,
): ContactAnswer | undefined {
  const asked = request.contact as ContactRequest;
  const profileResult = result.results.get(asked.profile);
  if (profileResult === undefined || profileResult.status === 'error') return undefined;
  if (profileResult.status === 'skipped') return undefined;

  const port = graph.schemaOf(asked.profile).outputs.find((entry) => entry.type === 'sketch');
  const profile = port === undefined ? undefined : profileResult.outputs[port.id];
  if (profile === undefined || !isGeometry(profile)) return undefined;

  const ignore = new Set(asked.ignore);
  const document = request.document;
  const without = Graph.fromJSON(registry, {
    ...document,
    nodes: document.nodes.filter((node) => !ignore.has(node.id)),
    edges: document.edges.filter((edge) => !ignore.has(edge.from.node) && !ignore.has(edge.to.node)),
  });

  // Anything built from this profile already is this extrusion's sibling, not
  // something it could be meant to cut.
  const fromProfile = graph.downstreamOf(asked.profile);
  const bodies: Array<{ body: BodyKey; hash: string; shape: Shape }> = [];
  for (const [body, shown] of planDisplay(without, { rolledBackTo: request.rolledBackTo ?? null })) {
    const nodeId = shown.nodeId;
    if (shown.mode !== 'model' || shown.kind !== 'solid') continue;
    if (ignore.has(nodeId) || fromProfile.has(nodeId)) continue;
    const nodeResult = result.results.get(nodeId);
    const value = nodeResult?.outputs[shown.portId];
    if (nodeResult === undefined || value === undefined || !isGeometry(value)) continue;
    // A sheet has no volume to run into and nothing to join onto.
    if (formOf(oc, value.handle as Shape) !== 'solid') continue;
    bodies.push({ body, hash: nodeResult.hash, shape: value.handle as Shape });
  }

  const key = [
    profileResult.hash,
    asked.distance,
    ...bodies.map((body) => `${body.body}:${body.hash}`),
  ].join('|');
  const known = contactAnswers.get(key);
  if (known !== undefined) return known;

  const answer: ContactAnswer = {
    profile: asked.profile,
    distance: asked.distance,
    overlaps: [],
    touches: [],
    closed: false,
  };
  // Only what the sketch closes can run into a body or stand on one; its
  // curves sweep sheets, which take no volume from anything.
  const faces = profileFaces(oc, profile.handle as Shape);
  answer.closed = faces.length > 0;
  const closed = faces.length > 0 ? gathered(oc, faces) : null;
  const normal = profile.plane?.normal ?? { x: 0, y: 0, z: 1 };
  const probe = closed === null ? null : probeExtrude(oc, closed, normal, asked.distance);
  closed?.delete?.();
  if (probe !== null) {
    try {
      for (const body of bodies) {
        const contact = probe.against(body.shape);
        if (contact === null) continue;
        if (contact.overlap > 0) answer.overlaps.push({ body: body.body, volume: contact.overlap });
        else if (contact.touches) answer.touches.push(body.body);
      }
    } finally {
      probe.dispose();
    }
  }

  contactAnswers.set(key, answer);
  while (contactAnswers.size > 16) contactAnswers.delete(contactAnswers.keys().next().value!);
  return answer;
}

/** Export re-solves, which is nearly free: every shape is already cached. */
function exportShapes(request: ExportRequest): void {
  const graph = Graph.fromJSON(registry, request.document);
  const result = evaluator.evaluate(graph);

  const shapes: Shape[] = [];
  let surfacesLeftOut = 0;
  for (const body of request.bodies) {
    const { node, port } = bodyOf(body);
    const nodeResult = result.results.get(node);
    if (nodeResult === undefined) continue;
    if (nodeResult.status === 'error' || nodeResult.status === 'skipped') continue;
    // Sketches are never exported, only what is solid.
    if (graph.schemaOf(node).outputs.find((entry) => entry.id === port)?.type !== 'geometry') continue;

    const value = nodeResult.outputs[port];
    if (value === undefined || !isGeometry(value)) continue;
    const shape = value.handle as Shape;
    // STEP carries surfaces; a print needs an inside, which a sheet has not.
    if (request.format === 'stl' && formOf(oc, shape) === 'sheet') {
      surfacesLeftOut += 1;
      continue;
    }
    shapes.push(shape);
  }

  if (shapes.length === 0) {
    throw new Error(
      surfacesLeftOut > 0
        ? 'A surface cannot be printed: it has no inside. Thicken it, or export STEP'
        : 'Nothing solid to export',
    );
  }

  const shape = compoundOf(oc, shapes);
  const data =
    request.format === 'step'
      ? writeStep(oc, shape)
      : writeBinaryStl(tessellate(oc, shape, EXPORT_DEFLECTION, 0.2).mesh);

  post({ type: 'exported', requestId: request.requestId, format: request.format, data, surfacesLeftOut }, [
    data.buffer,
  ]);
}

function handle(request: MainToWorker): void {
  try {
    if (request.type === 'solve') solve(request);
    else exportShapes(request);
  } catch (thrown) {
    post({
      type: 'failed',
      requestId: request.requestId,
      message: thrown instanceof Error ? thrown.message : String(thrown),
    });
  }
}

self.onmessage = (event: MessageEvent<MainToWorker>) => {
  const message = event.data;
  if (!ready) {
    // Keep only the newest request; older parameter values are already stale.
    pending.length = 0;
    pending.push(message);
    return;
  }
  handle(message);
};

async function start(): Promise<void> {
  const started = performance.now();
  oc = await loadKernel();

  registry = createKernelRegistry(oc);
  evaluator = new Evaluator(registry, new LruCache(256, disposeCacheEntry));

  ready = true;
  post({ type: 'ready', loadMs: performance.now() - started });

  const queued = pending.pop();
  pending.length = 0;
  if (queued !== undefined) handle(queued);
}

void start();
