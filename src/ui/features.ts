import { givenName } from '../core/bodies.js';
import { bodyKey, type BodyKey } from '../core/body.js';
import type { Graph } from '../core/graph.js';
import { spliceAfter } from '../core/rewire.js';
import { piecesOf } from '../core/pieces.js';
import type { DataType, NodeId, PortId, PortRef, Value, Vec3 } from '../core/types.js';
import { EXTRUDE_OPERATIONS } from '../nodes/solid.js';
import { MIRROR_OPERATIONS } from '../nodes/mirror.js';
import { PATTERN_AXES, PATTERN_OPERATIONS } from '../nodes/pattern.js';
import { REVOLVE_AXES } from '../nodes/revolve.js';
import { THICKEN_DIRECTIONS } from '../nodes/surface.js';
import { COLUMN_GAP, NODE_WIDTH, ROW_GAP, nodeHeight } from './metrics.js';

/**
 * 'face' is not a port type. It means: pick a face, wire this geometry port to
 * the body it belongs to, and write the selector into the node's nx/ny/nz/rank
 * inputs — the same normal-and-rank reference the face nodes use.
 *
 * 'edges' works the same way for a set of edges: it wires this geometry port to
 * the body, and puts the references in an Edge Selection node wired to `edges`.
 */
export type OperandKind =
  | Extract<DataType, 'sketch' | 'geometry' | 'plane'>
  | 'face'
  | 'edges';

export const FACE_SELECTOR_PORTS = ['nx', 'ny', 'nz', 'rank'] as const;

export interface OperandSpec {
  id: string;
  label: string;
  type: OperandKind;
  /** Leaving it empty falls back to the node's declared port default. */
  optional?: boolean;
  /**
   * For an operand wanting a surface: a face of a solid clicked here is copied
   * off as one first, by a Copy Face node put in front of the feature — the
   * way a face clicked for a plane becomes a Face Plane node.
   */
  copiesFace?: boolean;
  /**
   * Several, not one: for a face operand, several faces of the one body; for
   * a body operand, any number of bodies, wired to the ports the node grows
   * (`id1`, `id2`, …). Clicking another adds it, clicking one already picked
   * takes it out, and the operand stays waiting for more until the dialog is
   * done.
   */
  many?: boolean;
}

export interface NumberSpec {
  id: string;
  label: string;
  value: number;
}

/** A line of text the feature keeps, such as what a split calls each half. */
export interface TextSpec {
  id: string;
  label: string;
  /** Shown while empty: what the thing is called when nothing is typed. */
  placeholder?: string;
  /**
   * The name of the piece standing for this output of the node, rather than
   * an input of the node: a split's halves are named on their pieces
   * (`src/core/pieces.ts`).
   */
  names?: string;
}

/** A fixed set of answers, such as what an extrude does to the body it meets. */
export interface ChoiceSpec {
  id: string;
  label: string;
  options: readonly string[];
  value: string;
}

export interface FeatureSpec {
  id: string;
  label: string;
  nodeType: string;
  operands: readonly OperandSpec[];
  numbers: readonly NumberSpec[];
  choices?: readonly ChoiceSpec[];
  texts?: readonly TextSpec[];
  /**
   * 'sketch' hands off to interactive drawing instead of building a node, and
   * 'edit' reopens the sketch already selected rather than making anything.
   */
  kind?: 'node' | 'sketch' | 'edit';
  /**
   * Whether this feature goes *into* the chain at its first operand rather than
   * onto the end of it — taking everything that was reading that operand with
   * it, so what comes after is built on the result instead of on the operand.
   *
   * Moving a body needs this and nothing else does yet: a move appended after a
   * bored block is a second body sitting beside the first, where what was meant
   * was the block moving and the bore going with it. At the end of a chain,
   * where nothing is reading the operand, it is an ordinary connect.
   */
  splice?: boolean;
  /**
   * Optional operands of which at least one must be given: a split cuts with a
   * plane or with a surface, and with neither has nothing to cut with. Until
   * one is given there is no preview — building one would only fail, and take
   * the body it was to be made from off the screen while it did.
   */
  oneOf?: readonly string[];
  /**
   * Whether Operation and Target default from what the extrusion meets: cut
   * what it runs into, join what it stands on. Only what the person has not
   * set by hand is decided this way.
   */
  autoOperation?: boolean;
}

export interface FeatureGroup {
  label: string;
  features: readonly FeatureSpec[];
}

export interface FeatureTab {
  id: string;
  label: string;
  groups: readonly FeatureGroup[];
}

const sketchPlane: OperandSpec = {
  id: 'plane',
  label: 'Plane',
  type: 'plane',
  optional: true,
};

/**
 * A profile turned about an axis: a line drawn in its sketch, or one of the
 * world's. The Solid tab's starts as a new body; the Surface tab's sweeps the
 * sketch's curves instead of filling its outlines.
 */
function revolveFeature(id: string, label: string, operation: string): FeatureSpec {
  return {
    id,
    label,
    nodeType: 'solid.revolve',
    operands: [
      { id: 'profile', label: 'Profile', type: 'sketch' },
      // A surface is not combined with anything, as on Extrude Surface.
      ...(operation === 'New surface'
        ? []
        : [{ id: 'target', label: 'Target body', type: 'geometry', optional: true } as const]),
    ],
    numbers: [{ id: 'angle', label: 'Angle', value: 360 }],
    choices: [
      { id: 'axis', label: 'Axis', options: REVOLVE_AXES, value: 'Line in sketch' },
      { id: 'operation', label: 'Operation', options: EXTRUDE_OPERATIONS, value: operation },
    ],
  };
}

function combine(id: string, label: string): FeatureSpec {
  return {
    id,
    label,
    nodeType: `solid.${id}`,
    operands: [
      { id: 'base', label: 'Base', type: 'geometry' },
      // Any number, clicked one after another: three bosses unioned onto a
      // plate are one Union, not three.
      { id: 'tool', label: 'Tools', type: 'geometry', many: true },
    ],
    numbers: [],
  };
}

/**
 * The port the `index`th body (from 1) of an operand taking several is wired
 * to. Slots are numbered (`surface1`, `surface2`, …), except where the node
 * already had a port by the operand's own name before it took several — a
 * Combine's `tool` — which stays the first.
 */
export function slotPort(graph: Graph, nodeType: string, operandId: string, index: number): PortId {
  const bare = graph.registry.require(nodeType).inputs.some((port) => port.id === operandId);
  return index === 1 && bare ? operandId : `${operandId}${index}`;
}

/** Which slot a port is of an operand taking several, or null for none of them. */
export function slotOf(port: PortId, operandId: string): number | null {
  if (!port.startsWith(operandId)) return null;
  const suffix = port.slice(operandId.length);
  if (suffix === '') return 1;
  return /^\d+$/.test(suffix) ? Number(suffix) : null;
}

function datumPlane(id: string, label: string): FeatureSpec {
  return { id, label, nodeType: `plane.${id}`, operands: [], numbers: [] };
}

/** Operand and number ids are the target node's input port ids, so building is generic. */
export const tabs: readonly FeatureTab[] = [
  {
    id: 'solid',
    label: 'Solid',
    groups: [
      {
        label: 'Create',
        // A sketch first: it is what an extrude is made from, and starting one
        // opens a tab of its own with everything for drawing in it.
        features: [
          {
            id: 'sketch',
            label: 'Create Sketch',
            nodeType: 'sketch.constrained',
            kind: 'sketch',
            operands: [{ id: 'plane', label: 'Plane', type: 'plane' }],
            numbers: [],
          },
          {
            id: 'edit-sketch',
            label: 'Edit Sketch',
            nodeType: 'sketch.constrained',
            kind: 'edit',
            operands: [],
            numbers: [],
          },
          {
            id: 'extrude',
            label: 'Extrude',
            nodeType: 'solid.extrude',
            autoOperation: true,
            operands: [
              { id: 'profile', label: 'Profile', type: 'sketch' },
              { id: 'target', label: 'Target body', type: 'geometry', optional: true },
            ],
            numbers: [{ id: 'distance', label: 'Distance', value: 10 }],
            choices: [
              {
                id: 'operation',
                label: 'Operation',
                options: EXTRUDE_OPERATIONS,
                value: 'New body',
              },
            ],
          },
          revolveFeature('revolve', 'Revolve', 'New body'),
        ],
      },
      {
        label: 'Modify',
        features: [
          {
            id: 'fillet',
            label: 'Fillet',
            nodeType: 'solid.fillet',
            operands: [{ id: 'solid', label: 'Edges', type: 'edges' }],
            numbers: [{ id: 'radius', label: 'Radius', value: 2 }],
          },
          {
            id: 'chamfer',
            label: 'Chamfer',
            nodeType: 'solid.chamfer',
            operands: [{ id: 'solid', label: 'Edges', type: 'edges' }],
            numbers: [{ id: 'distance', label: 'Distance', value: 2 }],
          },
          {
            id: 'shell',
            label: 'Shell',
            nodeType: 'solid.shell',
            operands: [{ id: 'solid', label: 'Open faces', type: 'face', many: true }],
            numbers: [{ id: 'thickness', label: 'Thickness', value: 2 }],
          },
          {
            id: 'move',
            label: 'Move',
            nodeType: 'solid.move',
            operands: [{ id: 'solid', label: 'Body', type: 'geometry' }],
            numbers: [
              { id: 'dx', label: 'X', value: 0 },
              { id: 'dy', label: 'Y', value: 0 },
              { id: 'dz', label: 'Z', value: 0 },
            ],
            splice: true,
          },
          {
            // One body in, two out, named by which side of the plane or the
            // surface they lie. One of the two cuts; the node says so if both
            // or neither is given.
            id: 'split',
            label: 'Split Body',
            nodeType: 'solid.split',
            operands: [
              { id: 'solid', label: 'Body', type: 'geometry' },
              { id: 'plane', label: 'Plane', type: 'plane', optional: true },
              { id: 'surface', label: 'Surface', type: 'geometry', optional: true },
            ],
            oneOf: ['plane', 'surface'],
            // What the two halves are called, named here so they need not be
            // renamed one by one afterwards.
            texts: [
              { id: 'frontName', label: 'Front name', placeholder: 'Front', names: 'front' },
              { id: 'backName', label: 'Back name', placeholder: 'Back', names: 'back' },
            ],
            numbers: [],
          },
          {
            // A body, solid or surface, or faces copied off a solid, mirrored
            // in a plane: as a new body beside it, or joined to it. One of the
            // two is mirrored; Faces is armed by clicking its row.
            id: 'mirror',
            label: 'Mirror',
            nodeType: 'solid.mirror',
            operands: [
              { id: 'body', label: 'Body', type: 'geometry', optional: true },
              { id: 'plane', label: 'Mirror plane', type: 'plane' },
              { id: 'face', label: 'Faces', type: 'geometry', copiesFace: true, many: true, optional: true },
            ],
            oneOf: ['body', 'face'],
            numbers: [],
            choices: [
              { id: 'operation', label: 'Operation', options: MIRROR_OPERATIONS, value: 'New body' },
            ],
          },
          {
            // A body repeated along a plane's two axes — the XY plane's unless
            // another is given — as one body, or cut from or joined to a
            // target: four corner holes from one pin.
            id: 'pattern',
            label: 'Rectangular Pattern',
            nodeType: 'solid.pattern',
            operands: [
              { id: 'body', label: 'Body', type: 'geometry' },
              { id: 'target', label: 'Target body', type: 'geometry', optional: true },
              { id: 'plane', label: 'Plane', type: 'plane', optional: true },
            ],
            numbers: [
              { id: 'xCount', label: 'X count', value: 2 },
              { id: 'xSpacing', label: 'X spacing', value: 20 },
              { id: 'yCount', label: 'Y count', value: 1 },
              { id: 'ySpacing', label: 'Y spacing', value: 20 },
            ],
            choices: [
              { id: 'operation', label: 'Operation', options: PATTERN_OPERATIONS, value: 'New body' },
            ],
          },
          {
            // A body repeated about an axis: a world axis, or square to a
            // plane through its middle — a face clicked for it turns the
            // copies about that face's centre.
            id: 'circularpattern',
            label: 'Circular Pattern',
            nodeType: 'solid.circularpattern',
            operands: [
              { id: 'body', label: 'Body', type: 'geometry' },
              { id: 'target', label: 'Target body', type: 'geometry', optional: true },
              { id: 'plane', label: 'Axis plane', type: 'plane', optional: true },
            ],
            numbers: [
              { id: 'count', label: 'Count', value: 4 },
              { id: 'angle', label: 'Angle', value: 360 },
            ],
            choices: [
              { id: 'axis', label: 'Axis', options: PATTERN_AXES, value: 'Z axis' },
              { id: 'operation', label: 'Operation', options: PATTERN_OPERATIONS, value: 'New body' },
            ],
          },
        ],
      },
      {
        label: 'Combine',
        features: [combine('cut', 'Cut'), combine('union', 'Union'), combine('intersect', 'Intersect')],
      },
      {
        label: 'Construct',
        features: [
          datumPlane('xy', 'XY Plane'),
          datumPlane('xz', 'XZ Plane'),
          datumPlane('yz', 'YZ Plane'),
          {
            id: 'offset',
            label: 'Offset Plane',
            nodeType: 'plane.offset',
            operands: [{ id: 'plane', label: 'Plane', type: 'plane' }],
            numbers: [{ id: 'distance', label: 'Distance', value: 10 }],
          },
          {
            // Halfway between two faces or planes, placed to mirror the first
            // onto the second: what a symmetric part is mirrored about.
            id: 'midplane',
            label: 'Mid Plane',
            nodeType: 'plane.mid',
            operands: [
              { id: 'a', label: 'First', type: 'plane' },
              { id: 'b', label: 'Second', type: 'plane' },
            ],
            numbers: [],
          },
        ],
      },
    ],
  },
  {
    // Surfaces have a tab of their own, as solids do: what makes and changes
    // sheets, in one place. Extrude here is the same node as on the Solid tab,
    // starting from a surface rather than deciding, so a closed outline drawn
    // to be a tube becomes one.
    id: 'surface',
    label: 'Surface',
    groups: [
      {
        label: 'Create',
        features: [
          {
            id: 'extrude-surface',
            label: 'Extrude Surface',
            nodeType: 'solid.extrude',
            operands: [{ id: 'profile', label: 'Profile', type: 'sketch' }],
            numbers: [{ id: 'distance', label: 'Distance', value: 10 }],
            choices: [
              {
                id: 'operation',
                label: 'Operation',
                options: EXTRUDE_OPERATIONS,
                value: 'New surface',
              },
            ],
          },
          revolveFeature('revolve-surface', 'Revolve Surface', 'New surface'),
        ],
      },
      {
        label: 'Modify',
        features: [
          {
            id: 'offset-surface',
            label: 'Offset Surface',
            nodeType: 'surface.offset',
            operands: [{ id: 'surface', label: 'Surface or face', type: 'geometry', copiesFace: true }],
            numbers: [{ id: 'distance', label: 'Distance', value: 5 }],
          },
          {
            // A face of a solid is copied off first, as Offset Surface does,
            // so a plate can be grown off a face without drawing it again.
            id: 'thicken',
            label: 'Thicken',
            nodeType: 'surface.thicken',
            operands: [{ id: 'surface', label: 'Surface or face', type: 'geometry', copiesFace: true }],
            numbers: [{ id: 'thickness', label: 'Thickness', value: 2 }],
            choices: [
              {
                id: 'direction',
                label: 'Direction',
                options: THICKEN_DIRECTIONS,
                value: 'Front',
              },
            ],
          },
          {
            // Any number of surfaces, clicked one after another; a face of a
            // solid is copied off first, as for Thicken.
            id: 'stitch',
            label: 'Stitch',
            nodeType: 'surface.stitch',
            operands: [
              { id: 'surface', label: 'Surfaces', type: 'geometry', copiesFace: true, many: true },
            ],
            numbers: [{ id: 'tolerance', label: 'Tolerance', value: 0.01 }],
          },
        ],
      },
    ],
  },
];

/**
 * Ready-made profiles: a rectangle or a circle as a node of its own, sized by
 * its ports rather than drawn. They have no button — drawing a rectangle or a
 * circle is what a sketch is for, and two ways to make one on the Solid tab
 * was one too many — but documents are made of them, the starter model among
 * them, so their dialog is kept for reopening such a node to edit it.
 */
const profileSpecs: readonly FeatureSpec[] = [
  {
    id: 'rectangle',
    label: 'Rectangle',
    nodeType: 'sketch.rectangle',
    operands: [sketchPlane],
    numbers: [
      { id: 'width', label: 'Width', value: 40 },
      { id: 'height', label: 'Height', value: 25 },
      { id: 'u', label: 'U', value: 0 },
      { id: 'v', label: 'V', value: 0 },
    ],
  },
  {
    id: 'circle',
    label: 'Circle',
    nodeType: 'sketch.circle',
    operands: [sketchPlane],
    numbers: [
      { id: 'radius', label: 'Radius', value: 8 },
      { id: 'u', label: 'U', value: 0 },
      { id: 'v', label: 'V', value: 0 },
    ],
  },
];

export const features: readonly FeatureSpec[] = [
  ...tabs.flatMap((tab) => tab.groups.flatMap((group) => group.features)),
  ...profileSpecs,
];

/**
 * The dialog a node of this type was built by, where there is one.
 *
 * What makes a node reopenable is that a dialog knows how to say what it is:
 * its numbers, its choices and what it is built on. A sketch has a dialog of
 * its own kind — the drawing session — and is deliberately not offered here.
 */
export function specForNode(graph: Graph, nodeId: NodeId): FeatureSpec | null {
  const node = graph.getNode(nodeId);
  if (node === undefined) return null;
  return features.find((spec) => spec.nodeType === node.type && spec.kind === undefined) ?? null;
}

/** Where a plane came from: an existing node, or a face that needs a reference node. */
/**
 * An operand as chosen: a node, or a face of a body.
 *
 * `port` says which of the node's outputs was meant, for a node that makes more
 * than one body — the half of a split that was clicked. Left out, the node's
 * first output of the type wanted is meant, which for every node with one body
 * is the only one.
 */
export type PlaneChoice =
  | { kind: 'node'; nodeId: NodeId; port?: PortId }
  | { kind: 'face'; nodeId: NodeId; port?: PortId; normal: Vec3; rank: number };

/**
 * Turn a plane choice into a port, creating the face reference node when the
 * plane came from a picked face. Ids of anything created are appended to
 * `created` so a failed build can be rolled back.
 */
export function resolvePlaneSource(
  graph: Graph,
  choice: PlaneChoice,
  created: NodeId[],
): PortRef {
  if (choice.kind === 'node') {
    const port = outputPortFor(graph, choice.nodeId, 'plane');
    if (port === null) throw new Error('That node does not produce a plane');
    return port;
  }

  const source = outputPortFor(graph, choice.nodeId, 'geometry', choice.port);
  if (source === null) throw new Error('A face reference needs a solid');

  const node = graph.addNode('face.plane', {
    inputs: {
      nx: choice.normal.x,
      ny: choice.normal.y,
      nz: choice.normal.z,
      rank: choice.rank,
    },
  });
  created.push(node.id);
  graph.connect(source, { node: node.id, port: 'solid' });
  placeDownstream(graph, node.id);

  return { node: node.id, port: 'plane' };
}

/**
 * An empty sketch on the chosen plane, ready to be drawn into.
 *
 * Nothing is inferred here: what ends up in it is what gets drawn, and the
 * session writes that to the node as it goes.
 */
export function createSketchNode(graph: Graph, source: PlaneChoice): NodeId {
  const created: NodeId[] = [];

  try {
    const plane = resolvePlaneSource(graph, source, created);
    const node = graph.addNode('sketch.constrained', {
      inputs: { points: [], entities: [], constraints: [], dims: [] },
    });
    created.push(node.id);

    graph.connect(plane, { node: node.id, port: 'plane' });
    placeDownstream(graph, node.id);
    return node.id;
  } catch (thrown) {
    for (const nodeId of created.reverse()) graph.removeNode(nodeId);
    throw thrown;
  }
}

/**
 * The output port on `nodeId` that can drive an operand of the given type: the
 * one asked for, when it is of that type, or else the first that is.
 */
export function outputPortFor(
  graph: Graph,
  nodeId: NodeId,
  type: DataType,
  wanted?: PortId,
): PortRef | null {
  const node = graph.getNode(nodeId);
  if (node === null || node === undefined) return null;
  const schema = graph.schemaOf(nodeId);
  const port =
    schema.outputs.find((candidate) => candidate.type === type && candidate.id === wanted) ??
    schema.outputs.find((candidate) => candidate.type === type);
  return port === undefined ? null : { node: nodeId, port: port.id };
}

/** The body a node and an optional port name, or null for a node making none. */
export function bodyFor(graph: Graph, nodeId: NodeId, port?: PortId): BodyKey | null {
  const source = outputPortFor(graph, nodeId, 'geometry', port);
  return source === null ? null : bodyKey(source.node, source.port);
}

/**
 * What could fill an operand of the given type: one entry per output of that
 * type, so the two halves of a split are offered apart. A node with one such
 * output is listed by its own name, as it always was.
 */
export function candidatesFor(
  graph: Graph,
  type: DataType,
  exclude: ReadonlySet<NodeId> = new Set(),
): Array<{ nodeId: NodeId; port: PortId; label: string }> {
  const results: Array<{ nodeId: NodeId; port: PortId; label: string }> = [];
  for (const node of graph.allNodes()) {
    if (exclude.has(node.id)) continue;
    const schema = graph.schemaOf(node.id);
    // A body handed on by a piece is offered as the piece, once.
    const pieces = piecesOf(graph, node.id);
    const ports = schema.outputs.filter((port) => port.type === type && !pieces.has(port.id));
    const name = node.label ?? schema.label;
    for (const port of ports) {
      const given = givenName(graph, bodyKey(node.id, port.id));
      const label = given ?? (ports.length > 1 ? `${name} · ${port.label}` : name);
      results.push({ nodeId: node.id, port: port.id, label });
    }
  }
  return results;
}

function overlaps(
  a: { x: number; y: number; h: number },
  b: { x: number; y: number; h: number },
): boolean {
  return Math.abs(a.x - b.x) < NODE_WIDTH && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** Place a new node one column right of its producers, nudged clear of neighbours. */
export function placeDownstream(graph: Graph, nodeId: NodeId): void {
  const height = nodeHeight(graph.schemaOf(nodeId));
  const sources = graph.incomingEdges(nodeId).map((edge) => graph.requireNode(edge.from.node));

  let x = 0;
  let y = 0;

  if (sources.length > 0) {
    x = Math.max(...sources.map((source) => source.position.x)) + NODE_WIDTH + COLUMN_GAP;
    y = Math.round(sources.reduce((sum, source) => sum + source.position.y, 0) / sources.length);
  } else {
    for (const node of graph.allNodes()) {
      if (node.id === nodeId) continue;
      x = Math.max(x, node.position.x);
    }
    x = graph.nodeCount > 1 ? x + NODE_WIDTH + COLUMN_GAP : 0;
  }

  const others = graph
    .allNodes()
    .filter((node) => node.id !== nodeId)
    .map((node) => ({
      x: node.position.x,
      y: node.position.y,
      h: nodeHeight(graph.schemaOf(node.id)),
    }));

  while (others.some((other) => overlaps({ x, y, h: height }, other))) {
    y += height + ROW_GAP;
  }

  graph.setPosition(nodeId, { x, y });
}

/**
 * The node standing for one of the three planes through the origin.
 *
 * Clicking a square in the view means "this plane", and a plane in this program
 * is a node — so one is made unless the document already has that plane, in
 * which case it is the one already there. A second XY Plane node would say
 * nothing the first does not.
 */
export function originPlaneNode(
  graph: Graph,
  axis: 'xy' | 'xz' | 'yz',
): { nodeId: NodeId; created: boolean } {
  const type = `plane.${axis}`;
  const existing = graph.allNodes().find((node) => node.type === type);
  if (existing !== undefined) return { nodeId: existing.id, created: false };

  const node = graph.addNode(type);
  placeDownstream(graph, node.id);
  return { nodeId: node.id, created: true };
}

export function buildFeature(
  graph: Graph,
  spec: FeatureSpec,
  operands: Record<string, PortRef>,
  numbers: Record<string, Value>,
  /**
   * The point in the history being worked at, if the view is rolled back to
   * one. A feature built on that node goes in *there* rather than on the end,
   * which is what makes rolling back somewhere to work rather than to look.
   */
  spliceAt: NodeId | null = null,
): NodeId {
  const node = graph.addNode(spec.nodeType, { inputs: numbers });

  const first = spec.operands[0];
  const source = first === undefined ? undefined : operands[first.id];
  const atMarker = spliceAt !== null && source !== undefined && source.node === spliceAt;
  const into = spec.splice === true || atMarker ? first?.id : undefined;

  try {
    for (const [portId, source] of Object.entries(operands)) {
      // The spliced operand is not connected here: `spliceAfter` wires it, and
      // it refuses a node whose input is already spoken for.
      if (portId === into) continue;
      graph.connect(source, { node: node.id, port: portId });
    }

    if (into !== undefined) {
      if (source === undefined) throw new Error('There is nothing to splice this onto');
      spliceAfter(graph, source.node, node.id, source.port);
    }
  } catch (thrown) {
    graph.removeNode(node.id);
    throw thrown;
  }

  placeDownstream(graph, node.id);
  return node.id;
}
