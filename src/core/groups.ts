import type { Graph } from './graph.js';
import type { DataType, GroupId, NodeGroup, NodeId, PortId } from './types.js';

/**
 * What a group is, as opposed to how it is drawn.
 *
 * Rolling a group up replaces its members with one box, so the box has to be
 * something the graph could have had in their place: a single step that reads
 * from outside and is read from outside. That fails when a wire leaves the
 * group and comes back in — the box would then be upstream of a node that is
 * upstream of it. Such a set is not convex, and it is the one rule a group
 * has to keep.
 */

/**
 * A node outside the set that sits on a path from the set back into it, or
 * null if there is none. Naming it is what lets a refusal say what to do.
 *
 * Such a node is exactly one that is both downstream and upstream of the set.
 */
export function betweenNode(graph: Graph, members: ReadonlySet<NodeId>): NodeId | null {
  const below = outsideReach(members, (id) => graph.outgoingEdges(id).map((edge) => edge.to.node));
  if (below.size === 0) return null;
  const above = outsideReach(members, (id) => graph.incomingEdges(id).map((edge) => edge.from.node));

  // Of those, one the set reads into directly: the one a person would think of
  // as "the node in between".
  for (const id of members) {
    for (const edge of graph.outgoingEdges(id)) {
      if (below.has(edge.to.node) && above.has(edge.to.node)) return edge.to.node;
    }
  }
  for (const id of below) if (above.has(id)) return id;
  return null;
}

/** Nodes outside the set reachable from it, stepping by `next`. */
function outsideReach(members: ReadonlySet<NodeId>, next: (id: NodeId) => NodeId[]): Set<NodeId> {
  const reached = new Set<NodeId>();
  const stack = [...members];
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const other of next(id)) {
      if (members.has(other) || reached.has(other)) continue;
      reached.add(other);
      stack.push(other);
    }
  }
  return reached;
}

export function isConvex(graph: Graph, members: Iterable<NodeId>): boolean {
  return betweenNode(graph, new Set(members)) === null;
}

/** The reason these nodes cannot be grouped, or null if they can. */
export function canGroup(graph: Graph, nodeIds: readonly NodeId[]): string | null {
  const members = new Set(nodeIds);
  if (members.size < 2) return 'Shift-click another node to group it with this one';
  for (const id of members) if (graph.getNode(id) === undefined) return `Unknown node: ${id}`;

  const between = betweenNode(graph, members);
  if (between !== null) {
    return `${nameOf(graph, between)} is wired between them — include it too`;
  }
  return null;
}

/** Whether the group is drawn as one box right now. */
export function isRolledUp(graph: Graph, group: NodeGroup): boolean {
  return group.collapsed === true && isConvex(graph, group.members);
}

/** The group whose box stands in for this node at the moment, if any. */
export function rolledUpGroupOf(graph: Graph, nodeId: NodeId): NodeGroup | undefined {
  const group = graph.groupOf(nodeId);
  return group !== undefined && isRolledUp(graph, group) ? group : undefined;
}

export function groupName(graph: Graph, group: NodeGroup): string {
  return group.label ?? defaultGroupName(graph, group);
}

/**
 * Named after what it ends in. A chain is usually read by its result — the
 * sketch, extrude and fillet that make a bracket are "the bracket" — and the
 * last member is the closest thing to that a group knows about itself.
 */
export function defaultGroupName(graph: Graph, group: NodeGroup): string {
  const members = new Set(group.members);
  const ends = group.members.filter((id) =>
    graph.outgoingEdges(id).every((edge) => !members.has(edge.to.node)),
  );
  const last = ends[ends.length - 1] ?? group.members[0]!;
  return `${nameOf(graph, last)} group`;
}

function nameOf(graph: Graph, nodeId: NodeId): string {
  return graph.getNode(nodeId)?.label ?? graph.schemaOf(nodeId).label;
}

/** One port on a rolled-up box: the member port it stands for. */
export interface BoundaryPort {
  readonly node: NodeId;
  readonly port: PortId;
  readonly type: DataType;
  readonly label: string;
}

export interface Boundary {
  /** Member inputs wired from outside the group. */
  readonly inputs: readonly BoundaryPort[];
  /**
   * Member outputs read from outside, and the results of members nothing reads
   * at all — the end of the chain, which is what a rolled-up chain is for.
   */
  readonly outputs: readonly BoundaryPort[];
}

/**
 * The ports a rolled-up box shows, in the order its members were wired.
 *
 * Each is a real port on a real member, so a wire dragged to the box is a wire
 * to that member; the box adds no node of its own to the document.
 */
export function boundaryOf(graph: Graph, group: NodeGroup): Boundary {
  const members = new Set(group.members);
  const order = graph.topologicalOrder().filter((id) => members.has(id));
  const many = members.size > 1;
  const label = (nodeId: NodeId, portLabel: string): string =>
    many ? `${nameOf(graph, nodeId)} · ${portLabel}` : portLabel;

  const inputs: BoundaryPort[] = [];
  const outputs: BoundaryPort[] = [];
  const seenOut = new Set<string>();

  for (const nodeId of order) {
    const schema = graph.schemaOf(nodeId);
    for (const port of schema.inputs) {
      const edge = graph.incomingEdge(nodeId, port.id);
      if (edge === undefined || members.has(edge.from.node)) continue;
      inputs.push({ node: nodeId, port: port.id, type: port.type, label: label(nodeId, port.label) });
    }

    const wires = graph.outgoingEdges(nodeId);
    const add = (portId: PortId): void => {
      const key = `${nodeId}:${portId}`;
      if (seenOut.has(key)) return;
      const port = schema.outputs.find((entry) => entry.id === portId);
      if (port === undefined) return;
      seenOut.add(key);
      outputs.push({ node: nodeId, port: port.id, type: port.type, label: label(nodeId, port.label) });
    };
    for (const port of schema.outputs) {
      if (wires.some((edge) => edge.from.port === port.id && !members.has(edge.to.node))) add(port.id);
    }
    if (wires.length === 0) {
      for (const port of schema.outputs) {
        if (port.hidden !== true && port.echoes === undefined) add(port.id);
      }
    }
  }
  return { inputs, outputs };
}

/**
 * Opens a group out, with its members gathered where its box was.
 *
 * The members keep their shape relative to one another; the layout then moves
 * them from there, so they appear to unfold out of the box rather than jump
 * back to wherever they were when it was shut.
 */
export function expandGroup(graph: Graph, groupId: GroupId): void {
  const group = graph.requireGroup(groupId);
  if (group.collapsed !== true) return;
  let left = Infinity;
  let top = Infinity;
  for (const id of group.members) {
    const at = graph.requireNode(id).position;
    left = Math.min(left, at.x);
    top = Math.min(top, at.y);
  }
  const dx = group.position.x - left;
  const dy = group.position.y - top;
  if (Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)) {
    for (const id of group.members) {
      const at = graph.requireNode(id).position;
      graph.setPosition(id, { x: at.x + dx, y: at.y + dy });
    }
  }
  graph.setGroupCollapsed(groupId, false);
}
