export type NodeId = string;
export type EdgeId = string;
export type PortId = string;
export type GroupId = string;

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Plain data, so it hashes, serializes and needs no disposal. */
export interface PlaneValue {
  readonly kind: 'plane';
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly xAxis: Vec3;
}

export interface GeometryRef {
  readonly kind: 'geometry';
  readonly handle: unknown;
  /** Present on profiles, so features built on them can follow the sketch plane. */
  readonly plane?: PlaneValue;
  /**
   * Faces this operation brought into being, where it can say — the rounding a
   * fillet added, the bevel a chamfer cut. What a feature is responsible for is
   * those faces, not the whole body it handed on.
   */
  readonly newFaces?: readonly unknown[];
  /**
   * On a sketch's profile: which entity each edge was built from, by the
   * entity's permanent id (`Sketch.ids`). What a face swept from the edge will
   * be named after (`docs/naming.md`).
   */
  readonly sketchEdges?: readonly SketchEdge[];
  /**
   * Every face of the body, with the names it answers to (`docs/naming.md`).
   * A face carries more than one name where faces were merged, and none where
   * an operation before it does not name what it makes yet. Absent from a
   * body made by such an operation.
   */
  readonly faceNames?: readonly FaceName[];
}

export interface SketchEdge {
  /** A kernel edge of the profile, owned by the profile's cache entry. */
  readonly edge: unknown;
  /** `sketch:entity`, the entity by its permanent id. */
  readonly name: string;
  /** Where the entity comes in its sketch: the lowest names a region. */
  readonly order: number;
}

export interface FaceName {
  /** A kernel face of the body, owned by the body's cache entry. */
  readonly face: unknown;
  /** Sorted, so the first is the face's name wherever one is shown. */
  readonly names: readonly string[];
}

export type Value =
  | number
  | boolean
  | string
  | Vec3
  | PlaneValue
  | GeometryRef
  | Value[]
  | null;

export type DataType =
  | 'number'
  | 'boolean'
  | 'string'
  | 'vector'
  | 'plane'
  | 'geometry'
  | 'sketch'
  | 'list'
  | 'edges'
  | 'faces'
  | 'any';

export interface PortDef {
  readonly id: PortId;
  readonly label: string;
  readonly type: DataType;
  readonly default?: Value;
  /** Stored and evaluated as usual, but not drawn as a row on the node. */
  readonly hidden?: boolean;
  /**
   * Carried by the node but not part of what it makes — where a dimension was
   * dragged to, and nothing else of that sort. Kept out of the hash, so moving
   * a label does not rebuild the geometry it labels.
   */
  readonly cosmetic?: boolean;
  /** A fixed set of answers, drawn as a dropdown rather than a text field. */
  readonly options?: readonly string[];
  /**
   * The node reads the body on this port without standing in for it. What it
   * makes is a body of its own — a face copied off a block as a surface — and
   * the body it read stays on screen, in the structure, and unreplaced. Nor is
   * it handed through when the node is suppressed: nothing passes through a
   * node that only looked.
   */
  readonly keeps?: boolean;
  /**
   * An output that just repeats an input of this id. A dimension a node holds is
   * worth reading elsewhere — a bore radius driving the fillet that breaks its
   * edge — so it is offered as an output without the node having to say so again
   * when it evaluates.
   */
  readonly echoes?: PortId;
}

/** Ports and presentation. The main thread knows this much without a kernel. */
export interface NodeSchema {
  readonly type: string;
  readonly label: string;
  readonly category: string;
  readonly inputs: readonly PortDef[];
  readonly outputs: readonly PortDef[];
  /**
   * Ports a node grows for itself, from what it is holding. A profile drawn with
   * six points needs six named dimensions, and only the node knows that, so the
   * type declares how to work them out rather than listing them.
   */
  readonly expand?: (inputs: Record<PortId, Value>) => {
    inputs?: readonly PortDef[];
    outputs?: readonly PortDef[];
  };
  /**
   * Inputs that are always one more than are wired: `prefix1`, `prefix2`, …,
   * as many as the input `count` holds. Wiring the last adds another and
   * unwiring trims the spare ones, so a node taking any number of bodies
   * always has a free slot to drop the next one on. The graph keeps `count`;
   * `expand` makes the ports from it.
   */
  readonly grows?: { readonly count: PortId; readonly prefix: string; readonly min: number };
}

export interface NodeDefinition extends NodeSchema {
  evaluate(inputs: Record<PortId, Value>, context: EvaluationContext): Record<PortId, Value>;
  /**
   * Puts the names of the faces it makes in its output, and those names hold
   * its node id (`docs/naming.md`). So it is cached under its own id: two
   * nodes alike in every input would otherwise share one result, and the
   * second would hand on faces named after the first.
   */
  readonly names?: boolean;
}

export interface EvaluationContext {
  /** The node being evaluated: what the faces it makes are named after. */
  readonly nodeId: NodeId;
}

/** An unwired input port carries a literal in `inputs`; a wired one ignores it. */
export interface GraphNode {
  readonly id: NodeId;
  readonly type: string;
  label?: string;
  position: { x: number; y: number };
  inputs: Record<PortId, Value>;
  /**
   * Whether this node's geometry is drawn. Left unset it follows the automatic
   * rule — a result that something downstream consumes steps out of the way —
   * and setting it pins the answer either way.
   */
  visible?: boolean;
  /**
   * Whether the feature is held back. A suppressed node stays where it is,
   * keeps its wires and its numbers, and hands its input on untouched — the
   * model as it would be without this feature, without losing the feature.
   * Only a node something passes through can be suppressed; there is nothing
   * for an extrude to hand on but the solid it was asked not to make.
   */
  suppressed?: boolean;
  /**
   * Whether the person put this node where it is. The graph is laid out by
   * its wiring, but a node someone dragged stays where they dropped it and
   * everything else is laid out around it.
   */
  pinned?: boolean;
  /**
   * How the bodies born at this node look. Presentation, like a group: it
   * never reaches the evaluator's hash, so recolouring a body rebuilds nothing.
   * Carried with the body's identity, as its name is (`src/core/appearance.ts`).
   */
  appearance?: Appearance;
}

/** How a body looks. Only a colour so far; finish joins it here when it comes. */
export interface Appearance {
  /** `#rrggbb`. */
  colour: string;
}

/**
 * Nodes gathered under one name, which can be rolled up into a single box.
 *
 * Purely presentation: a group never reaches the evaluator's hash, so rolling
 * a chain up or opening it out costs no geometry.
 */
export interface NodeGroup {
  readonly id: GroupId;
  label?: string;
  /** Nodes directly in this group; nodes in groups inside it are theirs. */
  members: NodeId[];
  /** The group this one sits inside, if any. */
  parent?: GroupId;
  /** Drawn as one box standing for all its members. */
  collapsed?: boolean;
  /** Where the box sits while collapsed, or the frame's corner while open. */
  position: { x: number; y: number };
  /** The box was put where it is by hand. */
  pinned?: boolean;
}

export interface PortRef {
  readonly node: NodeId;
  readonly port: PortId;
}

export interface Edge {
  readonly id: EdgeId;
  readonly from: PortRef;
  readonly to: PortRef;
}

export function isVec3(v: Value): v is Vec3 {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    'x' in v &&
    'y' in v &&
    'z' in v
  );
}

export function isPlane(v: Value): v is PlaneValue {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    'kind' in v &&
    (v as PlaneValue).kind === 'plane'
  );
}

export function typesCompatible(source: DataType, target: DataType): boolean {
  if (source === 'any' || target === 'any') return true;
  return source === target;
}
