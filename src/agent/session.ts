import { avatarRoot, avatarsOf, makeAvatar } from '../core/avatars.js';
import { feedersOf, isExpression, renameNode, setFormula } from '../core/formulas.js';
import { groupDisplay, planGroup } from '../core/groups.js';
import { planLayout } from '../ui/layout.js';
import { nodeHeight } from '../ui/metrics.js';
import { groupOfUnit } from '../ui/rollup.js';
import { bodiesOf } from '../core/bodies.js';
import { bodyOf, type BodyKey } from '../core/body.js';
import { LruCache } from '../core/cache.js';
import { documentToText, parseDocument } from '../core/document.js';
import { Evaluator, type NodeResult } from '../core/evaluator.js';
import { Graph } from '../core/graph.js';
import { foldAllLists } from '../core/lists.js';
import { ensurePieces } from '../core/pieces.js';
import type { NodeRegistry } from '../core/registry.js';
import type { GeometryRef, NodeId, PortDef, Value, Vec3 } from '../core/types.js';
import { formOf } from '../geometry/forms.js';
import type { OpenCascadeInstance, Shape } from '../geometry/kernel.js';
import { disposeCacheEntry, isGeometry, tessellate } from '../geometry/kernel.js';
import { ShapeIndex, edgeNamesOf, faceNamesOf } from '../geometry/naming.js';
import { matchingFaces } from '../nodes/face.js';

/** Below what is laid out already, where `group` starts a new group. */
const GROUP_GAP = 100;

/**
 * A design worked on without a browser, for a model building one by command.
 *
 * The same graph, registry, evaluator and kernel as the app's worker, so what
 * is built here is what the app shows. Every change is followed by an
 * evaluation, and what comes back is what a person would look at: which nodes
 * failed and why, and each body's kind, size and volume. The kernel fails
 * quietly, so a model that is not shown the numbers cannot tell a wrong body
 * from a right one.
 */

export interface BodyReport {
  /** `node/port`, as the app keys bodies. */
  body: string;
  name: string;
  form: 'solid' | 'sheet' | 'other';
  volume: number;
  area: number;
  min: Vec3;
  max: Vec3;
  faces: number;
  edges: number;
}

export interface Report {
  nodes: number;
  /** Nodes that failed, with the reason each gave. */
  errors: { node: NodeId; label: string; error: string }[];
  bodies: BodyReport[];
}

export interface PortSummary {
  id: string;
  label: string;
  type: string;
  default?: Value;
  options?: readonly string[];
  hidden?: boolean;
}

export interface TypeSummary {
  type: string;
  label: string;
  category: string;
  inputs: PortSummary[];
  outputs: PortSummary[];
  /** Ports that appear once inputs are set, such as a polygon's corners. */
  grows: boolean;
}

export interface FaceSummary {
  index: number;
  planar: boolean;
  normal: Vec3;
  centre: Vec3;
  area: number;
  /** What face.plane and Shell take: the normal and the rank among faces facing that way. */
  byDirection: [number, number, number, number] | null;
  /** What Copy Face takes: the centroid's place in the bounding box, and the area. */
  byPlace: { fx: number; fy: number; fz: number; area: number };
  /** Where the face came from (`docs/naming.md`); empty where nothing names it yet. */
  names: string[];
}

export interface EdgeSummary {
  index: number;
  midpoint: Vec3;
  direction: Vec3;
  length: number;
  /** The seven numbers Fillet and Chamfer keep for this edge. */
  ref: number[];
  /** The faces either side, by name: `{a|b}`, or null on a body that is not named. */
  name: string | null;
}

const round = (value: number, places = 4): number => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};
const roundVec = (v: Vec3, places = 4): Vec3 => ({
  x: round(v.x, places),
  y: round(v.y, places),
  z: round(v.z, places),
});

function summarisePort(port: PortDef): PortSummary {
  return {
    id: port.id,
    label: port.label,
    type: port.type,
    ...(port.default === undefined ? {} : { default: port.default }),
    ...(port.options === undefined ? {} : { options: port.options }),
    ...(port.hidden === true ? { hidden: true } : {}),
  };
}

export class DesignSession {
  readonly graph: Graph;
  private readonly evaluator: Evaluator;
  private results: ReadonlyMap<NodeId, NodeResult> | null = null;

  constructor(
    readonly oc: OpenCascadeInstance,
    readonly registry: NodeRegistry,
  ) {
    this.graph = new Graph(registry);
    this.evaluator = new Evaluator(registry, new LruCache(256, disposeCacheEntry));
    this.graph.subscribe(() => {
      this.results = null;
    });
  }

  // ------------------------------------------------------------ documents

  load(text: string): void {
    this.graph.restore(parseDocument(text));
    // As the app does on opening: a split's pieces and folded lists are part
    // of how a saved document is read, not of what it says.
    ensurePieces(this.graph);
    foldAllLists(this.graph);
  }

  clear(): void {
    this.graph.restore({ version: 1, nodes: [], edges: [] });
  }

  text(): string {
    return documentToText(this.graph.toJSON());
  }

  // ------------------------------------------------------------ the catalogue

  types(only?: readonly string[]): TypeSummary[] {
    return this.registry
      .list()
      .filter((schema) => only === undefined || only.length === 0 || only.includes(schema.type))
      .map((schema) => ({
        type: schema.type,
        label: schema.label,
        category: schema.category,
        // Ports a node grows from what it holds are listed as a fresh node has
        // them: Mirror's and Pattern's bodies come from `expand`, and a model
        // building by command cannot connect what it is never told exists.
        inputs: [
          ...schema.inputs,
          ...(schema.expand?.(
            Object.fromEntries(
              schema.inputs.filter((port) => port.default !== undefined).map((port) => [port.id, port.default!]),
            ),
          ).inputs ?? []),
        ].map(summarisePort),
        outputs: schema.outputs.filter((port) => port.echoes === undefined).map(summarisePort),
        grows: schema.expand !== undefined || schema.grows !== undefined,
      }));
  }

  // ------------------------------------------------------------ editing

  add(type: string, inputs: Record<string, Value>, options: { id?: string; label?: string } = {}): NodeId {
    if (this.registry.get(type) === undefined) {
      throw new Error(`There is no node type "${type}" — list them with \`types\``);
    }
    if (options.id !== undefined && this.graph.getNode(options.id) !== undefined) {
      throw new Error(`There is already a node "${options.id}"`);
    }
    const node = this.graph.addNode(type, options.id === undefined ? {} : { id: options.id });
    try {
      // Named as the editor names it: a parameter's name is checked against
      // the others, and formulas waiting for it are linked.
      if (options.label !== undefined) this.rename(node.id, options.label);
      this.set(node.id, inputs);
    } catch (thrown) {
      this.remove(node.id);
      throw thrown;
    }
    return node.id;
  }

  set(id: NodeId, inputs: Record<string, Value>): void {
    this.requireNode(id);
    for (const [port, value] of Object.entries(inputs)) {
      // Checked after each, since setting one can grow the ports the next is on.
      const known = this.graph.schemaOf(id).inputs.some((input) => input.id === port);
      if (!known) {
        const ports = this.graph
          .schemaOf(id)
          .inputs.map((input) => input.id)
          .join(', ');
        throw new Error(`${id} has no input "${port}" — it has ${ports}`);
      }
      // A formula links the parameters it names, as it does in the editor;
      // `formula=94` arrives as a number and is a formula all the same.
      if (port === 'formula' && isExpression(this.graph, id)) setFormula(this.graph, id, String(value));
      else this.graph.setInput(id, port, value);
    }
  }

  rename(id: NodeId, label: string): void {
    this.requireNode(id);
    const refused = renameNode(this.graph, id, label);
    if (refused !== null) throw new Error(refused);
  }

  /** The node's eye: a hidden node's body or plane is not drawn, in wireCAD or in a picture. */
  setShown(id: NodeId, shown: boolean): void {
    this.requireNode(id);
    this.graph.setVisibility(id, shown ? undefined : false);
  }

  connect(from: string, to: string): void {
    const source = this.portRef(from, 'outputs');
    const target = this.portRef(to, 'inputs');
    this.graph.connect(source, target);
  }

  /**
   * Wires a parameter's or expression's value into an input through an avatar
   * made for it: the value is shown where it is used, and no wire crosses the
   * graph back to where it is worked out. Returns the avatar.
   */
  use(source: string, to: string): NodeId {
    this.requireNode(source);
    if (avatarRoot(this.graph, source) === null) throw new Error(`${source} is not a Number or an Expression`);
    const target = this.portRef(to, 'inputs');
    const refusal = this.graph.canConnect({ node: source, port: 'result' }, target);
    if (refusal !== null) throw new Error(refusal);
    const at = this.graph.requireNode(target.node).position;
    const avatar = makeAvatar(this.graph, source, { x: at.x - 320, y: at.y });
    // Placed by the layout, beside what it feeds, not pinned where it was made.
    this.graph.setPinned(avatar, false);
    this.graph.connect({ node: avatar, port: 'result' }, target);
    return avatar;
  }

  disconnect(to: string): void {
    const target = this.portRef(to, 'inputs');
    const edge = this.graph.incomingEdge(target.node, target.port);
    if (edge === undefined) throw new Error(`Nothing is wired into ${to}`);
    this.graph.disconnect(edge.id);
  }

  remove(id: NodeId): void {
    this.requireNode(id);
    // As in the editor: a parameter's avatars are it, and an expression's
    // feeders are part of it.
    const going = [...avatarsOf(this.graph, id), ...(isExpression(this.graph, id) ? feedersOf(this.graph, id) : [])];
    for (const other of going) if (this.graph.getNode(other) !== undefined) this.graph.removeNode(other);
    this.graph.removeNode(id);
  }

  /**
   * Puts nodes, and whole groups, into a named group. An avatar that serves
   * only what is being grouped goes in with it: it is drawn beside what it
   * feeds, and left outside it would sit alone with a wire into the box.
   */
  group(label: string, members: readonly string[], options: { id?: string; rolled?: boolean } = {}): string {
    const picked = new Set<NodeId>();
    for (const member of members) {
      if (this.graph.getGroup(member) !== undefined) for (const id of this.graph.nodesIn(member)) picked.add(id);
      else {
        this.requireNode(member);
        picked.add(member);
      }
    }
    for (const node of this.graph.allNodes()) {
      if (node.type !== 'math.avatar' || picked.has(node.id)) continue;
      const out = this.graph.allEdges().filter((edge) => edge.from.node === node.id);
      if (out.length > 0 && out.every((edge) => picked.has(edge.to.node))) picked.add(node.id);
    }
    const plan = planGroup(this.graph, [...picked]);
    if (typeof plan === 'string') throw new Error(plan);
    if (options.id !== undefined && this.graph.getGroup(options.id) !== undefined) {
      throw new Error(`There is already a group ${options.id}`);
    }
    const { id } = this.graph.addGroup(plan.nodes, {
      label,
      ...(options.id === undefined ? {} : { id: options.id }),
      ...(plan.parent === undefined ? {} : { parent: plan.parent }),
      ...(options.rolled === true ? { collapsed: true } : {}),
      adopt: plan.groups,
    });
    // Parts not wired to each other keep whatever order they are in, and every
    // node made by command starts at the same place. A new group starts just
    // below everything laid out so far, and the layout is run, so parts read
    // top to bottom in the order they were grouped, as wireCAD will show them.
    const inside = new Set(this.graph.nodesIn(id));
    let bottom = 0;
    for (const node of this.graph.allNodes()) {
      if (inside.has(node.id)) continue;
      bottom = Math.max(bottom, node.position.y + nodeHeight(this.graph.schemaOf(node.id)));
    }
    this.graph.setGroupPosition(id, { x: this.graph.requireGroup(id).position.x, y: bottom + GROUP_GAP });
    for (const nodeId of inside) {
      this.graph.setPosition(nodeId, { x: this.graph.requireNode(nodeId).position.x, y: bottom + GROUP_GAP });
    }
    if (groupDisplay(this.graph).get(id) === 'loose') {
      this.graph.removeGroup(id);
      throw new Error('A wire would leave that group and come back into it — include what it passes through');
    }
    this.layOut();
    return id;
  }

  /** Puts every node and group where wireCAD's layout would, as it does when a document opens. */
  layOut(): void {
    for (const [unit, at] of planLayout(this.graph)) {
      const groupId = groupOfUnit(unit);
      if (groupId !== null) this.graph.setGroupPosition(groupId, at);
      else this.graph.setPosition(unit, at);
    }
  }

  /** Lets go of a group; what was in it goes to the group around it, or loose. */
  ungroup(id: string): void {
    if (this.graph.getGroup(id) === undefined) throw new Error(`No group ${id}`);
    this.graph.removeGroup(id);
  }

  /** A rolled-up group is one box in the editor; open, its nodes are drawn in a frame. */
  setRolled(id: string, rolled: boolean): void {
    if (this.graph.getGroup(id) === undefined) throw new Error(`No group ${id}`);
    this.graph.setGroupCollapsed(id, rolled);
  }

  // ------------------------------------------------------------ reading back

  evaluate(): ReadonlyMap<NodeId, NodeResult> {
    this.results ??= this.evaluator.evaluate(this.graph).results;
    return this.results;
  }

  report(): Report {
    const results = this.evaluate();
    const errors: Report['errors'] = [];
    for (const node of this.graph.allNodes()) {
      const error = results.get(node.id)?.error;
      if (error !== undefined) {
        errors.push({
          node: node.id,
          label: node.label ?? this.graph.schemaOf(node.id).label,
          error,
        });
      }
    }
    const bodies: BodyReport[] = [];
    for (const entry of bodiesOf(this.graph)) {
      const shape = this.shapeAt(entry.body);
      if (shape === null) continue;
      bodies.push({
        body: entry.body,
        name: entry.name,
        ...this.measure(shape),
      });
    }
    return { nodes: this.graph.allNodes().length, errors, bodies };
  }

  /** The faces of a body, each with the references the nodes that pick faces take. */
  faces(body: string): FaceSummary[] {
    const { mesh, faceHandles, edgeHandles } = tessellate(this.oc, this.requireShape(body));
    const named = faceNamesOf(this.requireGeometry(body));
    const byShape = new ShapeIndex(named.map(({ face }) => face as Shape));
    const names = faceHandles.map((handle) => [...(named[byShape.find(handle)]?.names ?? [])]);
    for (const handle of [...faceHandles, ...edgeHandles]) handle.delete?.();
    return mesh.faces.map((face, index) => {
      let byDirection: FaceSummary['byDirection'] = null;
      if (face.planar) {
        const normal = roundVec(face.normal, 6);
        const rank = matchingFaces(mesh.faces, normal).findIndex((match) => match.face === face);
        if (rank >= 0) byDirection = [normal.x, normal.y, normal.z, rank];
      }
      return {
        index,
        planar: face.planar,
        normal: roundVec(face.normal),
        centre: roundVec(face.origin),
        area: round(face.area, 3),
        byDirection,
        byPlace: {
          fx: round(face.fraction.x),
          fy: round(face.fraction.y),
          fz: round(face.fraction.z),
          area: round(face.area, 3),
        },
        names: names[index]!,
      };
    });
  }

  /** The edges of a body, each with the reference Fillet and Chamfer keep. */
  edges(body: string): EdgeSummary[] {
    const shape = this.requireShape(body);
    const { mesh, faceHandles, edgeHandles } = tessellate(this.oc, shape);
    const faces = faceNamesOf(this.requireGeometry(body));
    const named = faces.length === 0 ? [] : edgeNamesOf(this.oc, shape, faces);
    const byShape = new ShapeIndex(named.map(({ edge }) => edge));
    const names = edgeHandles.map((handle) => named[byShape.find(handle)]?.name ?? null);
    for (const { edge } of named) edge.delete?.();
    for (const handle of [...faceHandles, ...edgeHandles]) handle.delete?.();
    return mesh.edges.map((edge, index) => ({
      index,
      midpoint: roundVec(edge.midpoint),
      direction: roundVec(edge.direction),
      length: round(edge.length, 4),
      ref: [
        edge.fraction.x,
        edge.fraction.y,
        edge.fraction.z,
        edge.direction.x,
        edge.direction.y,
        edge.direction.z,
        edge.length,
      ],
      name: names[index]!,
    }));
  }

  // ------------------------------------------------------------ helpers

  private requireNode(id: NodeId): void {
    if (this.graph.getNode(id) === undefined) throw new Error(`There is no node "${id}"`);
  }

  /** `node/port`, or a bare node for its first port of that side. */
  private portRef(text: string, side: 'inputs' | 'outputs'): { node: NodeId; port: string } {
    const [node, port] = text.split('/') as [string, string | undefined];
    this.requireNode(node);
    const ports = this.graph.schemaOf(node)[side].filter((candidate) => candidate.echoes === undefined);
    const chosen = port ?? ports[0]?.id;
    if (chosen === undefined || !this.graph.schemaOf(node)[side].some((candidate) => candidate.id === chosen)) {
      throw new Error(
        `${node} has no ${side === 'inputs' ? 'input' : 'output'} "${chosen ?? ''}" — it has ${ports.map((p) => p.id).join(', ')}`,
      );
    }
    return { node, port: chosen };
  }

  private shapeAt(body: string): Shape | null {
    const { node, port } = bodyOf(body as BodyKey);
    const value = this.evaluate().get(node)?.outputs[port];
    return value !== undefined && isGeometry(value) ? (value.handle as Shape) : null;
  }

  private requireShape(body: string): Shape {
    return this.requireGeometry(body).handle as Shape;
  }

  private requireGeometry(body: string): GeometryRef {
    const key = body.includes('/') ? body : `${body}/${this.firstGeometryPort(body)}`;
    const { node, port } = bodyOf(key as BodyKey);
    const value = this.evaluate().get(node)?.outputs[port];
    if (value === undefined || !isGeometry(value)) throw new Error(`${key} has no body — has it failed? See \`show\``);
    return value;
  }

  private firstGeometryPort(node: NodeId): string {
    this.requireNode(node);
    const port = this.graph.schemaOf(node).outputs.find((candidate) => candidate.type === 'geometry');
    if (port === undefined) throw new Error(`${node} makes no body`);
    return port.id;
  }

  private measure(shape: Shape): Omit<BodyReport, 'body' | 'name'> {
    const oc = this.oc;
    const volumeProps = new oc.GProp_GProps_1();
    oc.BRepGProp.VolumeProperties_1(shape, volumeProps, false, false, false);
    const volume = Math.abs(volumeProps.Mass() as number);
    volumeProps.delete();
    const areaProps = new oc.GProp_GProps_1();
    oc.BRepGProp.SurfaceProperties_1(shape, areaProps, false, false);
    const area = areaProps.Mass() as number;
    areaProps.delete();

    const box = new oc.Bnd_Box_1();
    oc.BRepBndLib.Add(shape, box, false);
    box.SetGap(0);
    const lo = box.CornerMin();
    const hi = box.CornerMax();
    const min = { x: lo.X(), y: lo.Y(), z: lo.Z() };
    const max = { x: hi.X(), y: hi.Y(), z: hi.Z() };
    lo.delete();
    hi.delete();
    box.delete();

    // Distinct ones: an explorer meets an edge once for each face it bounds.
    // The kernel's own shape map is not bound in this build, so it is done here.
    const count = (kind: unknown): number => {
      const explorer = new oc.TopExp_Explorer_2(shape, kind as never, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      const seen: Shape[] = [];
      while (explorer.More()) {
        const current = explorer.Current();
        if (seen.some((other) => other.IsSame(current))) current.delete?.();
        else seen.push(current);
        explorer.Next();
      }
      explorer.delete?.();
      for (const each of seen) each.delete?.();
      return seen.length;
    };
    const form = formOf(oc, shape);
    return {
      form: form === 'solid' || form === 'sheet' ? form : 'other',
      volume: round(volume, 3),
      area: round(area, 3),
      min: roundVec(min),
      max: roundVec(max),
      faces: count(oc.TopAbs_ShapeEnum.TopAbs_FACE),
      edges: count(oc.TopAbs_ShapeEnum.TopAbs_EDGE),
    };
  }
}
