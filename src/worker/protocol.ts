import type { BodyKey } from '../core/body.js';
import type { EvalStats, NodeStatus } from '../core/evaluator.js';
import type { SerializedGraph } from '../core/graph.js';
import type { NodeId, PlaneValue, PortId } from '../core/types.js';
import type { EdgeInfo, FaceInfo } from '../geometry/kernel.js';

export interface SolveRequest {
  type: 'solve';
  requestId: number;
  document: SerializedGraph;
  /**
   * Nodes to keep on screen even though something downstream has replaced them.
   *
   * A feature being set up replaces the body its operands are being picked
   * from, which would take that body — and the edges still being picked off it
   * — out of the view mid-gesture.
   */
  pinned?: NodeId[];
  /**
   * The point in the history to look at, if the view is rolled back.
   *
   * Everything downstream of it is treated as absent, which is what puts that
   * node's own result back on screen. It is a question about what to draw: no
   * node is recomputed differently, because every node's output is a value that
   * already exists after a solve.
   */
  rolledBackTo?: NodeId;
  /**
   * An extrude being set up, whose bare prism should be measured against the
   * bodies on screen so the dialog can default its operation and target.
   */
  contact?: ContactRequest;
}

export interface ContactRequest {
  /** The node whose profile is extruded. */
  profile: NodeId;
  distance: number;
  /**
   * The preview's own nodes. They are not bodies the extrusion could meet —
   * they are the extrusion — and while one cuts a body it stands in that
   * body's place on screen, which must not hide it from the question.
   */
  ignore: NodeId[];
}

export interface ContactAnswer {
  profile: NodeId;
  distance: number;
  overlaps: Array<{ body: BodyKey; volume: number }>;
  touches: BodyKey[];
  /** Whether the profile closes any outline: one that does not can only make a surface. */
  closed: boolean;
}

export type ExportFormat = 'stl' | 'step';

export interface ExportRequest {
  type: 'export';
  requestId: number;
  format: ExportFormat;
  document: SerializedGraph;
  bodies: BodyKey[];
}

export type MainToWorker = SolveRequest | ExportRequest;

export interface ExportedMessage {
  type: 'exported';
  requestId: number;
  format: ExportFormat;
  /** Always backed by a fresh, transferable ArrayBuffer — never the WASM heap. */
  data: Uint8Array<ArrayBuffer>;
  /** Surfaces asked for and not written: an STL is for printing, and a sheet has no inside. */
  surfacesLeftOut: number;
}

export interface ReadyMessage {
  type: 'ready';
  loadMs: number;
}

export interface NodeReport {
  nodeId: NodeId;
  status: NodeStatus;
  error?: string;
}

/**
 * What a mesh is drawn as. A sheet is a body like a solid — picked, selected,
 * shaded — but open, so it is seen from both sides.
 */
export type MeshKind = 'solid' | 'sheet' | 'sketch';

export interface MeshPayload {
  body: BodyKey;
  nodeId: NodeId;
  portId: PortId;
  kind: MeshKind;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  faceIds: Uint32Array;
  faces: FaceInfo[];
  /** Faces this node brought into being, by index into `faces`. */
  featureFaces: number[];
  edgePositions: Float32Array;
  edgeIds: Uint32Array;
  edges: EdgeInfo[];
}

export interface SolvedMessage {
  type: 'solved';
  requestId: number;
  reports: NodeReport[];
  visible: BodyKey[];
  /** Of those, the ones only on screen because the main thread pinned them. */
  pinnedShown: BodyKey[];
  /**
   * Of those, the ones drawn as an outline: the model as it stands, over the
   * earlier state the view is rolled back to.
   */
  rolledBack: BodyKey[];
  meshes: MeshPayload[];
  /** Resolved planes, so the interface can sketch on whatever a node produced. */
  planes: Record<NodeId, PlaneValue>;
  stats: EvalStats;
  /** The answer to the request's `contact`, when it had one and it could be given. */
  contact?: ContactAnswer;
  solveMs: number;
  meshMs: number;
  triangles: number;
}

export interface FailedMessage {
  type: 'failed';
  requestId: number;
  message: string;
}

export type WorkerToMain = ReadyMessage | SolvedMessage | FailedMessage | ExportedMessage;
