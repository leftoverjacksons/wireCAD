import type { PortLookup } from './registry.js';
import type {
  Appearance,
  Edge,
  EdgeId,
  GraphNode,
  GroupId,
  NodeGroup,
  NodeId,
  NodeSchema,
  PortDef,
  PortId,
  PortRef,
  Value,
} from './types.js';
import { typesCompatible } from './types.js';

export type GraphChange =
  | { kind: 'node-added'; nodeId: NodeId }
  | { kind: 'node-removed'; nodeId: NodeId }
  | { kind: 'node-moved'; nodeId: NodeId }
  /** The node's place in the document's order, which is its place in time. */
  | { kind: 'node-ordered'; nodeId: NodeId }
  | { kind: 'node-renamed'; nodeId: NodeId }
  | { kind: 'node-visibility'; nodeId: NodeId }
  | { kind: 'node-suppressed'; nodeId: NodeId }
  | { kind: 'node-pinned'; nodeId: NodeId }
  | { kind: 'node-appearance'; nodeId: NodeId }
  | { kind: 'input-changed'; nodeId: NodeId; portId: PortId }
  | { kind: 'edge-added'; edgeId: EdgeId }
  | { kind: 'edge-removed'; edgeId: EdgeId }
  | { kind: 'group-changed'; groupId: GroupId }
  | { kind: 'group-moved'; groupId: GroupId }
  | { kind: 'document-replaced' };

export type GraphListener = (change: GraphChange) => void;

export interface SerializedGraph {
  version: 1;
  nodes: GraphNode[];
  edges: Edge[];
  /** Absent from documents saved before nodes could be grouped. */
  groups?: NodeGroup[];
}

export interface AddNodeOptions {
  id?: NodeId;
  label?: string;
  position?: { x: number; y: number };
  inputs?: Record<PortId, Value>;
  visible?: boolean;
  suppressed?: boolean;
  pinned?: boolean;
  appearance?: Appearance;
  /**
   * Drop literals for ports this node does not have, instead of refusing.
   *
   * Only for loading a document. A literal with no port cannot affect anything,
   * so keeping the document openable is worth more than insisting on it; a
   * programmer setting a port that is not there still wants to be told.
   */
  lenient?: boolean;
}

/** Position, label and grouping are presentation-only and never affect evaluation. */
export function affectsEvaluation(change: GraphChange): boolean {
  return (
    change.kind !== 'node-moved' &&
    change.kind !== 'node-renamed' &&
    change.kind !== 'group-changed' &&
    change.kind !== 'group-moved'
  );
}

export class Graph {
  private nodes = new Map<NodeId, GraphNode>();
  private edges = new Map<EdgeId, Edge>();
  private outgoing = new Map<NodeId, Set<EdgeId>>();
  private incoming = new Map<NodeId, Set<EdgeId>>();
  private groupMap = new Map<GroupId, NodeGroup>();
  private listeners = new Set<GraphListener>();
  private counter = 0;
  /** While set, changes are made without telling anybody: loading a document. */
  private quiet = false;

  constructor(readonly registry: PortLookup) {}

  private freshId(prefix: string): string {
    return `${prefix}${++this.counter}`;
  }

  private emit(change: GraphChange): void {
    if (this.quiet) return;
    for (const listener of this.listeners) listener(change);
  }

  subscribe(listener: GraphListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  addNode(type: string, options: AddNodeOptions = {}): GraphNode {
    const definition = this.registry.require(type);
    const id = options.id ?? this.freshId('n');
    if (this.nodes.has(id)) throw new Error(`Duplicate node id: ${id}`);

    // Ports a node grows depend on what it is holding, so the values being set
    // are also what decides which ports exist. A saved document carries literals
    // for grown ports, and reloading it has to accept them.
    const provided = options.inputs ?? {};
    const grown = definition.expand?.(provided).inputs ?? [];
    const known = new Set([...definition.inputs, ...grown].map((port) => port.id));

    const inputs: Record<PortId, Value> = {};
    for (const [portId, value] of Object.entries(provided)) {
      if (!known.has(portId)) {
        if (options.lenient === true) continue;
        throw new Error(`Node type ${type} has no input port "${portId}"`);
      }
      inputs[portId] = value;
    }

    const node: GraphNode = {
      id,
      type,
      position: options.position ?? { x: 0, y: 0 },
      inputs,
    };
    if (options.label !== undefined) node.label = options.label;
    if (options.visible !== undefined) node.visible = options.visible;
    if (options.suppressed !== undefined) node.suppressed = options.suppressed;
    if (options.pinned === true) node.pinned = true;
    if (options.appearance !== undefined) node.appearance = { ...options.appearance };

    this.nodes.set(id, node);
    this.outgoing.set(id, new Set());
    this.incoming.set(id, new Set());
    this.emit({ kind: 'node-added', nodeId: id });
    return node;
  }

  removeNode(nodeId: NodeId): void {
    if (!this.nodes.has(nodeId)) throw new Error(`Unknown node: ${nodeId}`);
    const incident = [
      ...(this.incoming.get(nodeId) ?? []),
      ...(this.outgoing.get(nodeId) ?? []),
    ];
    for (const edgeId of incident) this.disconnect(edgeId);
    this.nodes.delete(nodeId);
    this.incoming.delete(nodeId);
    this.outgoing.delete(nodeId);
    const group = this.groupOf(nodeId);
    if (group !== undefined) this.dropMembers(group, [nodeId]);
    this.emit({ kind: 'node-removed', nodeId });
  }

  /**
   * Puts a node in the document's order right after another.
   *
   * The order nodes are kept in is the order they happened in: a view rolled
   * back to a node shows what came before it (`absentAt`). A feature built
   * while rolled back happens at that point, not at the end, so it is put
   * there rather than left where adding it put it.
   */
  placeAfter(nodeId: NodeId, anchor: NodeId): void {
    const node = this.requireNode(nodeId);
    this.requireNode(anchor);
    if (nodeId === anchor) return;
    const reordered = new Map<NodeId, GraphNode>();
    for (const [id, each] of this.nodes) {
      if (id === nodeId) continue;
      reordered.set(id, each);
      if (id === anchor) reordered.set(nodeId, node);
    }
    this.nodes = reordered;
    this.emit({ kind: 'node-ordered', nodeId });
  }

  getNode(nodeId: NodeId): GraphNode | undefined {
    return this.nodes.get(nodeId);
  }

  requireNode(nodeId: NodeId): GraphNode {
    const node = this.nodes.get(nodeId);
    if (node === undefined) throw new Error(`Unknown node: ${nodeId}`);
    return node;
  }

  allNodes(): GraphNode[] {
    return [...this.nodes.values()];
  }

  allEdges(): Edge[] {
    return [...this.edges.values()];
  }

  get nodeCount(): number {
    return this.nodes.size;
  }

  /**
   * The node's ports, including any it grew for itself. Everything that reads
   * ports goes through here; the registry only knows the type's fixed ones.
   */
  schemaOf(nodeId: NodeId): NodeSchema {
    const node = this.requireNode(nodeId);
    const base = this.registry.require(node.type);
    if (base.expand === undefined) return base;

    const grown = base.expand(node.inputs);
    return {
      ...base,
      inputs: [...base.inputs, ...(grown.inputs ?? [])],
      outputs: [...base.outputs, ...(grown.outputs ?? [])],
    };
  }

  inputPortOf(nodeId: NodeId, portId: PortId): PortDef | undefined {
    return this.schemaOf(nodeId).inputs.find((port) => port.id === portId);
  }

  outputPortOf(nodeId: NodeId, portId: PortId): PortDef | undefined {
    return this.schemaOf(nodeId).outputs.find((port) => port.id === portId);
  }

  setInput(nodeId: NodeId, portId: PortId, value: Value): void {
    const node = this.requireNode(nodeId);
    if (this.inputPortOf(nodeId, portId) === undefined) {
      throw new Error(`Node type ${node.type} has no input port "${portId}"`);
    }
    node.inputs[portId] = value;
    this.prune(node);
    this.emit({ kind: 'input-changed', nodeId, portId });
  }

  /**
   * Drops literals for ports the node no longer has.
   *
   * The ports a node grows depend on its own inputs, so setting one can take
   * another away: deleting a sketch dimension takes its port with it. The
   * number left behind would mean nothing, and worse, it would be refused the
   * next time the document was opened — which is a file that will not load,
   * reported far from what caused it.
   */
  private prune(node: GraphNode): void {
    if (this.registry.require(node.type).expand === undefined) return;

    const known = new Set(this.schemaOf(node.id).inputs.map((port) => port.id));
    for (const portId of Object.keys(node.inputs)) {
      if (!known.has(portId)) delete node.inputs[portId];
    }
    // A wire into a port that has gone would be an edge to nowhere: evaluation
    // would hand it to an input the node no longer reads, and the editor
    // would have no dot to draw it to.
    for (const edge of this.incomingEdges(node.id)) {
      if (!known.has(edge.to.port)) this.disconnect(edge.id);
    }
  }

  /** Literal on the port, else the port's declared default, else null. */
  inputValue(nodeId: NodeId, portId: PortId): Value {
    const node = this.requireNode(nodeId);
    const literal = node.inputs[portId];
    if (literal !== undefined) return literal;
    const port = this.inputPortOf(nodeId, portId);
    return port?.default ?? null;
  }

  setPosition(nodeId: NodeId, position: { x: number; y: number }): void {
    this.requireNode(nodeId).position = position;
    this.emit({ kind: 'node-moved', nodeId });
  }

  /** An empty name hands the node back to the label its type carries. */
  setLabel(nodeId: NodeId, label: string | undefined): void {
    const node = this.requireNode(nodeId);
    if (label === undefined || label.trim() === '') delete node.label;
    else node.label = label.trim();
    this.emit({ kind: 'node-renamed', nodeId });
  }

  /** `undefined` hands the node back to the automatic rule. */
  setVisibility(nodeId: NodeId, visible: boolean | undefined): void {
    const node = this.requireNode(nodeId);
    if (visible === undefined) delete node.visible;
    else node.visible = visible;
    this.emit({ kind: 'node-visibility', nodeId });
  }

  /**
   * Holds the feature back, or lets it act again.
   *
   * The graph only records the answer. What a suppressed node hands on is the
   * evaluator's business, and whether there is anything for it to hand on is a
   * question about ports that `passThroughOf` answers.
   */
  setSuppressed(nodeId: NodeId, suppressed: boolean | undefined): void {
    const node = this.requireNode(nodeId);
    if (suppressed === undefined || !suppressed) delete node.suppressed;
    else node.suppressed = true;
    this.emit({ kind: 'node-suppressed', nodeId });
  }

  /** Holds a node where it is, or hands it back to the automatic layout. */
  /** `undefined` hands the bodies born here back to the default look. */
  setAppearance(nodeId: NodeId, appearance: Appearance | undefined): void {
    const node = this.requireNode(nodeId);
    if (appearance === undefined) {
      if (node.appearance === undefined) return;
      delete node.appearance;
    } else {
      if (node.appearance?.colour === appearance.colour) return;
      node.appearance = { ...appearance };
    }
    this.emit({ kind: 'node-appearance', nodeId });
  }

  setPinned(nodeId: NodeId, pinned: boolean): void {
    const node = this.requireNode(nodeId);
    if (pinned === (node.pinned === true)) return;
    if (pinned) node.pinned = true;
    else delete node.pinned;
    this.emit({ kind: 'node-pinned', nodeId });
  }

  // ------------------------------------------------------------------- groups

  allGroups(): NodeGroup[] {
    return [...this.groupMap.values()];
  }

  getGroup(groupId: GroupId): NodeGroup | undefined {
    return this.groupMap.get(groupId);
  }

  requireGroup(groupId: GroupId): NodeGroup {
    const group = this.groupMap.get(groupId);
    if (group === undefined) throw new Error(`Unknown group: ${groupId}`);
    return group;
  }

  /** The innermost group a node is in. A node is a direct member of one group at most. */
  groupOf(nodeId: NodeId): NodeGroup | undefined {
    for (const group of this.groupMap.values()) {
      if (group.members.includes(nodeId)) return group;
    }
    return undefined;
  }

  /** Groups directly inside this one, or at the top level for `undefined`. */
  childGroups(groupId: GroupId | undefined): NodeGroup[] {
    return this.allGroups().filter((group) => group.parent === groupId);
  }

  /** The group and every group it sits inside, innermost first. */
  groupChain(groupId: GroupId): NodeGroup[] {
    const chain: NodeGroup[] = [];
    let current = this.groupMap.get(groupId);
    while (current !== undefined && !chain.includes(current)) {
      chain.push(current);
      current = current.parent === undefined ? undefined : this.groupMap.get(current.parent);
    }
    return chain;
  }

  /** Every node inside the group, however deeply. */
  nodesIn(groupId: GroupId): NodeId[] {
    const group = this.requireGroup(groupId);
    return [...group.members, ...this.childGroups(groupId).flatMap((child) => this.nodesIn(child.id))];
  }

  /** Whether `inner` is `outer` or sits somewhere inside it. */
  groupWithin(inner: GroupId, outer: GroupId): boolean {
    return this.groupChain(inner).some((group) => group.id === outer);
  }

  /**
   * Gathers nodes, and whole groups, into a new group.
   *
   * Nodes already directly in another group leave it, and adopted groups leave
   * their parent: one place each keeps "which box is this in" a question with
   * one answer. Whether the set makes a sensible group is `canGroup`'s
   * business, not this method's — the graph only records membership.
   */
  addGroup(
    members: readonly NodeId[],
    options: {
      id?: GroupId;
      label?: string;
      collapsed?: boolean;
      position?: { x: number; y: number };
      pinned?: boolean;
      /** The group this one sits inside. */
      parent?: GroupId;
      /** Groups to put inside this one. */
      adopt?: readonly GroupId[];
    } = {},
  ): NodeGroup {
    const unique = [...new Set(members)];
    const adopt = [...new Set(options.adopt ?? [])];
    if (unique.length === 0 && adopt.length === 0) throw new Error('A group needs something in it');
    for (const nodeId of unique) this.requireNode(nodeId);
    for (const groupId of adopt) this.requireGroup(groupId);
    if (options.parent !== undefined) {
      this.requireGroup(options.parent);
      for (const groupId of adopt) {
        if (this.groupWithin(options.parent, groupId)) {
          throw new Error('A group cannot be put inside itself');
        }
      }
    }

    const id = options.id ?? this.freshId('g');
    if (this.groupMap.has(id)) throw new Error(`Duplicate group id: ${id}`);

    const group: NodeGroup = { id, members: [], position: { x: 0, y: 0 } };
    if (options.parent !== undefined) group.parent = options.parent;
    // In the map before anything is taken from its old place, so that a parent
    // left empty by the move still has this group in it and is not removed.
    this.groupMap.set(id, group);

    for (const nodeId of unique) {
      const previous = this.groupOf(nodeId);
      if (previous !== undefined) this.dropMembers(previous, [nodeId]);
    }
    for (const groupId of adopt) {
      const child = this.requireGroup(groupId);
      const previous = child.parent;
      child.parent = id;
      if (previous !== undefined) this.dropIfEmpty(previous);
    }
    group.members = unique;
    group.position = options.position ?? this.cornerOf(this.nodesIn(id));
    if (options.label !== undefined && options.label.trim() !== '') group.label = options.label.trim();
    if (options.collapsed === true) group.collapsed = true;
    if (options.pinned === true) group.pinned = true;
    this.emit({ kind: 'group-changed', groupId: id });
    return group;
  }

  /**
   * Lets go of what is in the group; it all stays exactly as it is, only
   * ungathered — into the group around this one, if there is one.
   */
  removeGroup(groupId: GroupId): void {
    const group = this.requireGroup(groupId);
    const parent = group.parent === undefined ? undefined : this.groupMap.get(group.parent);
    for (const child of this.childGroups(groupId)) {
      if (parent === undefined) delete child.parent;
      else child.parent = parent.id;
    }
    if (parent !== undefined) parent.members = [...parent.members, ...group.members];
    this.groupMap.delete(groupId);
    this.emit({ kind: 'group-changed', groupId });
  }

  /**
   * Takes one node out of the group it is in, into the group around that one,
   * or loose. Whether that leaves a sensible group is `canLeaveGroup`'s
   * business; the graph only records membership.
   */
  leaveGroup(nodeId: NodeId): void {
    const group = this.groupOf(nodeId);
    if (group === undefined) return;
    const parent = group.parent === undefined ? undefined : this.groupMap.get(group.parent);
    if (parent !== undefined) {
      parent.members = [...parent.members, nodeId];
      this.emit({ kind: 'group-changed', groupId: parent.id });
    }
    this.dropMembers(group, [nodeId]);
  }

  setGroupCollapsed(groupId: GroupId, collapsed: boolean): void {
    const group = this.requireGroup(groupId);
    if (collapsed === (group.collapsed === true)) return;
    if (collapsed) group.collapsed = true;
    else delete group.collapsed;
    this.emit({ kind: 'group-changed', groupId });
  }

  /** An empty name hands the group back to its default name. */
  setGroupLabel(groupId: GroupId, label: string | undefined): void {
    const group = this.requireGroup(groupId);
    if (label === undefined || label.trim() === '') delete group.label;
    else group.label = label.trim();
    this.emit({ kind: 'group-changed', groupId });
  }

  setGroupPosition(groupId: GroupId, position: { x: number; y: number }): void {
    this.requireGroup(groupId).position = position;
    this.emit({ kind: 'group-moved', groupId });
  }

  setGroupPinned(groupId: GroupId, pinned: boolean): void {
    const group = this.requireGroup(groupId);
    if (pinned === (group.pinned === true)) return;
    if (pinned) group.pinned = true;
    else delete group.pinned;
    this.emit({ kind: 'group-changed', groupId });
  }

  /** Steps up the parent chain until it ends or repeats. */
  private groupChainLength(groupId: GroupId): number {
    const seen = new Set<GroupId>();
    let current = this.groupMap.get(groupId);
    while (current !== undefined) {
      if (seen.has(current.id)) return -1;
      seen.add(current.id);
      current = current.parent === undefined ? undefined : this.groupMap.get(current.parent);
    }
    return seen.size;
  }

  /** Top-left of the nodes' positions. */
  private cornerOf(members: readonly NodeId[]): { x: number; y: number } {
    let x = Infinity;
    let y = Infinity;
    for (const nodeId of members) {
      const node = this.nodes.get(nodeId);
      if (node === undefined) continue;
      x = Math.min(x, node.position.x);
      y = Math.min(y, node.position.y);
    }
    return Number.isFinite(x) ? { x, y } : { x: 0, y: 0 };
  }

  /** Takes nodes out of a group, and the group away once nothing is left in it. */
  private dropMembers(group: NodeGroup, nodeIds: readonly NodeId[]): void {
    group.members = group.members.filter((id) => !nodeIds.includes(id));
    this.emit({ kind: 'group-changed', groupId: group.id });
    this.dropIfEmpty(group.id);
  }

  /** An empty group goes, and so may the one it was in. */
  private dropIfEmpty(groupId: GroupId): void {
    const group = this.groupMap.get(groupId);
    if (group === undefined) return;
    if (group.members.length > 0 || this.childGroups(groupId).length > 0) return;
    this.groupMap.delete(groupId);
    this.emit({ kind: 'group-changed', groupId });
    if (group.parent !== undefined) this.dropIfEmpty(group.parent);
  }

  // -------------------------------------------------------------------- wires

  /** The reason this connection would be refused, or null if it is allowed. */
  canConnect(from: PortRef, to: PortRef): string | null {
    const source = this.nodes.get(from.node);
    if (source === undefined) return `Unknown node: ${from.node}`;
    const target = this.nodes.get(to.node);
    if (target === undefined) return `Unknown node: ${to.node}`;

    const outPort = this.outputPortOf(from.node, from.port);
    if (outPort === undefined) {
      return `Node type ${source.type} has no output port "${from.port}"`;
    }
    const inPort = this.inputPortOf(to.node, to.port);
    if (inPort === undefined) {
      return `Node type ${target.type} has no input port "${to.port}"`;
    }
    if (!typesCompatible(outPort.type, inPort.type)) {
      return `Cannot connect ${outPort.type} to ${inPort.type}`;
    }
    if (this.incomingEdge(to.node, to.port) !== undefined) {
      return `Input "${inPort.label}" is already connected`;
    }
    if (this.reaches(to.node, from.node)) {
      return 'That connection would create a cycle';
    }
    return null;
  }

  connect(from: PortRef, to: PortRef, edgeId?: EdgeId): Edge {
    const problem = this.canConnect(from, to);
    if (problem !== null) throw new Error(problem);

    const id = edgeId ?? this.freshId('e');
    if (this.edges.has(id)) throw new Error(`Duplicate edge id: ${id}`);

    const edge: Edge = { id, from, to };
    this.edges.set(edge.id, edge);
    this.outgoing.get(from.node)!.add(edge.id);
    this.incoming.get(to.node)!.add(edge.id);
    this.emit({ kind: 'edge-added', edgeId: edge.id });
    this.regrow(to.node);
    return edge;
  }

  disconnect(edgeId: EdgeId): void {
    const edge = this.edges.get(edgeId);
    if (edge === undefined) throw new Error(`Unknown edge: ${edgeId}`);
    this.edges.delete(edgeId);
    this.outgoing.get(edge.from.node)?.delete(edgeId);
    this.incoming.get(edge.to.node)?.delete(edgeId);
    this.emit({ kind: 'edge-removed', edgeId });
    if (this.nodes.has(edge.to.node)) this.regrow(edge.to.node);
  }

  /** Keeps a growing node's inputs at one more than the last one wired. */
  private regrow(nodeId: NodeId): void {
    const node = this.nodes.get(nodeId);
    if (node === undefined) return;
    const grows = this.registry.require(node.type).grows;
    if (grows === undefined) return;

    let last = 0;
    for (const edge of this.incomingEdges(nodeId)) {
      if (!edge.to.port.startsWith(grows.prefix)) continue;
      // The bare prefix is the first slot: a Union's `tool` was its only one
      // before it took more, and documents saved then still wire it.
      const suffix = edge.to.port.slice(grows.prefix.length);
      const index = suffix === '' ? 1 : Number(suffix);
      if (Number.isInteger(index)) last = Math.max(last, index);
    }
    const wanted = Math.max(grows.min, last + 1);
    if (node.inputs[grows.count] === wanted) return;
    node.inputs[grows.count] = wanted;
    this.prune(node);
    this.emit({ kind: 'input-changed', nodeId, portId: grows.count });
  }

  incomingEdges(nodeId: NodeId): Edge[] {
    const ids = this.incoming.get(nodeId);
    if (ids === undefined) return [];
    return [...ids].map((id) => this.edges.get(id)!);
  }

  outgoingEdges(nodeId: NodeId): Edge[] {
    const ids = this.outgoing.get(nodeId);
    if (ids === undefined) return [];
    return [...ids].map((id) => this.edges.get(id)!);
  }

  incomingEdge(nodeId: NodeId, portId: PortId): Edge | undefined {
    return this.incomingEdges(nodeId).find((edge) => edge.to.port === portId);
  }

  /** True if `target` is reachable from `source` by following wires downstream. */
  private reaches(source: NodeId, target: NodeId): boolean {
    if (source === target) return true;
    const stack: NodeId[] = [source];
    const seen = new Set<NodeId>();
    while (stack.length > 0) {
      const current = stack.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const edge of this.outgoingEdges(current)) {
        if (edge.to.node === target) return true;
        stack.push(edge.to.node);
      }
    }
    return false;
  }

  downstreamOf(nodeId: NodeId): Set<NodeId> {
    const result = new Set<NodeId>();
    const stack: NodeId[] = [nodeId];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const edge of this.outgoingEdges(current)) {
        if (result.has(edge.to.node)) continue;
        result.add(edge.to.node);
        stack.push(edge.to.node);
      }
    }
    return result;
  }

  topologicalOrder(): NodeId[] {
    const indegree = new Map<NodeId, number>();
    for (const id of this.nodes.keys()) indegree.set(id, 0);
    for (const edge of this.edges.values()) {
      indegree.set(edge.to.node, (indegree.get(edge.to.node) ?? 0) + 1);
    }

    const queue: NodeId[] = [];
    for (const [id, degree] of indegree) if (degree === 0) queue.push(id);

    const order: NodeId[] = [];
    while (queue.length > 0) {
      const id = queue.shift()!;
      order.push(id);
      for (const edge of this.outgoingEdges(id)) {
        const remaining = (indegree.get(edge.to.node) ?? 0) - 1;
        indegree.set(edge.to.node, remaining);
        if (remaining === 0) queue.push(edge.to.node);
      }
    }

    if (order.length !== this.nodes.size) throw new Error('Graph contains a cycle');
    return order;
  }

  toJSON(): SerializedGraph {
    return {
      version: 1,
      nodes: this.allNodes().map((node) => ({
        ...node,
        inputs: { ...node.inputs },
        ...(node.appearance !== undefined ? { appearance: { ...node.appearance } } : {}),
      })),
      edges: this.allEdges(),
      ...(this.groupMap.size === 0
        ? {}
        : {
            groups: this.allGroups().map((group) => ({
              ...group,
              members: [...group.members],
              position: { ...group.position },
            })),
          }),
    };
  }

  /**
   * Replaces everything here with a document.
   *
   * Loading can fail part way through — a type this build does not have, a port
   * that no longer exists — and a half-loaded document is worse than none: what
   * did get in keeps the ids it was given, so the next node added collides with
   * it, and the failure surfaces somewhere else entirely as a duplicate id. So
   * the document is loaded into a graph of its own first, and only one that
   * loaded completely is taken on here.
   */
  private load(data: SerializedGraph): void {
    const scratch = new Graph(this.registry);
    scratch.absorb(data);

    this.nodes = scratch.nodes;
    this.edges = scratch.edges;
    this.outgoing = scratch.outgoing;
    this.incoming = scratch.incoming;
    this.groupMap = scratch.groupMap;
    this.counter = scratch.counter;
  }

  /** Fills a graph from a document, leaving it part filled if it cannot finish. */
  private absorb(data: SerializedGraph): void {
    const previous = this.quiet;
    this.quiet = true;
    try {
      for (const node of data.nodes) {
        this.addNode(node.type, {
          id: node.id,
          lenient: true,
          position: { ...node.position },
          inputs: node.inputs,
          ...(node.label !== undefined ? { label: node.label } : {}),
          ...(node.visible !== undefined ? { visible: node.visible } : {}),
          ...(node.suppressed !== undefined ? { suppressed: node.suppressed } : {}),
          ...(node.pinned === true ? { pinned: true } : {}),
          ...(node.appearance !== undefined ? { appearance: node.appearance } : {}),
        });
      }
      for (const edge of data.edges) this.connect(edge.from, edge.to, edge.id);
      // A group naming a node the document no longer has keeps the rest; the
      // worker is handed documents with nodes filtered out, and a group is
      // only ever presentation. Parents are joined up once every group
      // exists, since a document lists them in no particular order.
      const groups = data.groups ?? [];
      for (const group of groups) {
        const loaded: NodeGroup = {
          id: group.id,
          members: group.members.filter((id) => this.nodes.has(id)),
          position: { ...group.position },
        };
        if (group.label !== undefined) loaded.label = group.label;
        if (group.collapsed === true) loaded.collapsed = true;
        if (group.pinned === true) loaded.pinned = true;
        this.groupMap.set(group.id, loaded);
      }
      for (const group of groups) {
        const parent = group.parent;
        if (parent === undefined || !this.groupMap.has(parent)) continue;
        const loaded = this.groupMap.get(group.id)!;
        loaded.parent = parent;
        // A parent chain that comes back round is no nesting at all.
        if (this.groupChain(group.id).length !== this.groupChainLength(group.id)) delete loaded.parent;
      }
      for (const group of groups) this.dropIfEmpty(group.id);
    } finally {
      this.quiet = previous;
    }

    let highest = 0;
    const ids = [
      ...data.nodes.map((n) => n.id),
      ...data.edges.map((e) => e.id),
      ...(data.groups ?? []).map((g) => g.id),
    ];
    for (const id of ids) {
      const suffix = Number.parseInt(id.slice(1), 10);
      if (Number.isFinite(suffix) && suffix > highest) highest = suffix;
    }
    this.counter = highest;
  }

  /** Replace the whole document in place, so existing views keep their handle on it. */
  restore(data: SerializedGraph): void {
    if (data.version !== 1) throw new Error(`Unsupported document version: ${data.version}`);
    this.load(data);
    this.emit({ kind: 'document-replaced' });
  }

  static fromJSON(registry: PortLookup, data: SerializedGraph): Graph {
    if (data.version !== 1) throw new Error(`Unsupported document version: ${data.version}`);
    const graph = new Graph(registry);
    graph.load(data);
    return graph;
  }
}
