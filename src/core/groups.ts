import { isAvatarLink } from './avatars.js';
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

/**
 * Why this node cannot be taken out of its group, or null if it can.
 *
 * What is left has to stay a group a wire cannot leave and come back into. A
 * node at either end of the group's chain can go; one in the middle cannot,
 * because the wire through it would then leave the group and return.
 */
export function canLeaveGroup(graph: Graph, nodeId: NodeId): string | null {
  const group = graph.groupOf(nodeId);
  if (group === undefined) return 'It is not in a group';
  const rest = graph.nodesIn(group.id).filter((id) => id !== nodeId);
  if (rest.length === 0) return null;
  if (isConvex(graph, rest)) return null;
  return 'It sits between other nodes of the group: wires would leave it and come back';
}

/** What grouping a set of picked nodes would make. */
export interface GroupPlan {
  /** The group the new one goes inside, if any. */
  readonly parent: GroupId | undefined;
  /** Nodes that become direct members. */
  readonly nodes: readonly NodeId[];
  /** Whole groups that go inside it. */
  readonly groups: readonly GroupId[];
}

/**
 * What grouping these nodes means, or why it cannot be done.
 *
 * A group whose nodes are all picked goes in whole, as a group inside the new
 * one, rather than being broken up; otherwise its picked nodes would be taken
 * out of it, which nobody asked for. Everything gathered has to be at one
 * level — all loose, or all inside the same group — so the new group has one
 * place to go.
 */
export function planGroup(graph: Graph, nodeIds: readonly NodeId[]): GroupPlan | string {
  const picked = new Set(nodeIds);
  for (const id of picked) if (graph.getNode(id) === undefined) return `Unknown node: ${id}`;

  const nodes = new Set<NodeId>();
  const groups = new Set<GroupId>();
  const parents = new Set<GroupId | undefined>();
  for (const nodeId of picked) {
    let item: { kind: 'node'; id: NodeId } | { kind: 'group'; id: GroupId } = { kind: 'node', id: nodeId };
    let around = graph.groupOf(nodeId);
    while (around !== undefined && graph.nodesIn(around.id).every((id) => picked.has(id))) {
      item = { kind: 'group', id: around.id };
      around = around.parent === undefined ? undefined : graph.getGroup(around.parent);
    }
    if (item.kind === 'node') nodes.add(item.id);
    else groups.add(item.id);
    parents.add(around?.id);
  }

  if (nodes.size + groups.size < 2) {
    return groups.size === 1
      ? 'That is one group already — pick something else to go with it'
      : 'Shift-click another node to group it with this one';
  }
  if (parents.size > 1) {
    const inside = [...parents].find((id) => id !== undefined);
    const name = inside === undefined ? 'a group' : groupName(graph, graph.requireGroup(inside));
    return `Some of those are in ${name} and some are not — group them one level at a time`;
  }

  const between = betweenNode(graph, picked);
  if (between !== null) {
    return `${nameOf(graph, between)} is wired between them — include it too`;
  }
  return { parent: [...parents][0], nodes: [...nodes], groups: [...groups] };
}

/** The reason these nodes cannot be grouped, or null if they can. */
export function canGroup(graph: Graph, nodeIds: readonly NodeId[]): string | null {
  const plan = planGroup(graph, nodeIds);
  return typeof plan === 'string' ? plan : null;
}

/** Makes the group a plan describes, rolled up or not. */
export function makeGroup(graph: Graph, plan: GroupPlan): NodeGroup {
  return graph.addGroup(plan.nodes, {
    ...(plan.parent === undefined ? {} : { parent: plan.parent }),
    adopt: plan.groups,
  });
}

/**
 * How each group is drawn at the moment:
 *
 * - `box` — rolled up into one box;
 * - `open` — its nodes drawn inside a frame, laid out as one block;
 * - `inside` — within a group that is rolled up, so not drawn at all;
 * - `loose` — cannot be kept together, because a wire leaves it and comes
 *   back in, so its contents are laid out as if it were not there and it
 *   says why.
 */
export type GroupDisplay = 'box' | 'open' | 'inside' | 'loose';

export function groupDisplay(graph: Graph): Map<GroupId, GroupDisplay> {
  const forced = new Set<GroupId>();
  for (;;) {
    const display = new Map<GroupId, GroupDisplay>();
    const visit = (group: NodeGroup, within: GroupDisplay | undefined): void => {
      let mine: GroupDisplay;
      if (within === 'box' || within === 'inside') mine = 'inside';
      else if (forced.has(group.id) || !isConvex(graph, graph.nodesIn(group.id))) mine = 'loose';
      else mine = group.collapsed === true ? 'box' : 'open';
      display.set(group.id, mine);
      for (const child of graph.childGroups(group.id)) visit(child, mine === 'loose' ? within : mine);
    };
    for (const group of graph.childGroups(undefined)) visit(group, undefined);

    // Each group is convex on its own, but several taken together can still
    // make a loop between them. The first one caught in a loop is let loose.
    const trapped = firstInLoop(graph, display);
    if (trapped === null) return display;
    forced.add(trapped);
  }
}

/**
 * Where a node is drawn within a container (an open group, or the top level
 * for `undefined`): itself, or the outermost box or frame it is inside, short
 * of the container. Null if the node is not in the container at all.
 */
export function unitWithin(
  graph: Graph,
  display: ReadonlyMap<GroupId, GroupDisplay>,
  container: GroupId | undefined,
  nodeId: NodeId,
): { kind: 'node'; id: NodeId } | { kind: 'group'; id: GroupId } | null {
  const around = graph.groupOf(nodeId);
  const chain = around === undefined ? [] : graph.groupChain(around.id);
  let inner = chain;
  if (container !== undefined) {
    const at = chain.findIndex((group) => group.id === container);
    if (at < 0) return null;
    inner = chain.slice(0, at);
  }
  for (let i = inner.length - 1; i >= 0; i--) {
    const kind = display.get(inner[i]!.id);
    if (kind === 'box' || kind === 'open') return { kind: 'group', id: inner[i]!.id };
  }
  return { kind: 'node', id: nodeId };
}

/** The open group a node or group is laid out in, or undefined for the top level. */
export function containerOf(
  graph: Graph,
  display: ReadonlyMap<GroupId, GroupDisplay>,
  start: GroupId | undefined,
): GroupId | undefined {
  let current = start === undefined ? undefined : graph.getGroup(start);
  while (current !== undefined) {
    if (display.get(current.id) === 'open') return current.id;
    current = current.parent === undefined ? undefined : graph.getGroup(current.parent);
  }
  return undefined;
}

/** A group drawn as a unit that sits in a loop with others at its level, if any. */
function firstInLoop(graph: Graph, display: ReadonlyMap<GroupId, GroupDisplay>): GroupId | null {
  const containers: Array<GroupId | undefined> = [
    undefined,
    ...[...display].filter(([, kind]) => kind === 'open').map(([id]) => id),
  ];
  for (const container of containers) {
    const unitOf = new Map<NodeId, string>();
    for (const node of graph.allNodes()) {
      const unit = unitWithin(graph, display, container, node.id);
      if (unit !== null) unitOf.set(node.id, unit.kind === 'group' ? `g:${unit.id}` : unit.id);
    }
    const next = new Map<string, Set<string>>();
    const indegree = new Map<string, number>();
    for (const unit of unitOf.values()) {
      next.set(unit, next.get(unit) ?? new Set());
      indegree.set(unit, 0);
    }
    for (const edge of graph.allEdges()) {
      const from = unitOf.get(edge.from.node);
      const to = unitOf.get(edge.to.node);
      if (from === undefined || to === undefined || from === to || next.get(from)!.has(to)) continue;
      next.get(from)!.add(to);
      indegree.set(to, indegree.get(to)! + 1);
    }
    const queue = [...indegree].filter(([, d]) => d === 0).map(([u]) => u);
    const done = new Set<string>();
    while (queue.length > 0) {
      const unit = queue.shift()!;
      done.add(unit);
      for (const to of next.get(unit)!) {
        indegree.set(to, indegree.get(to)! - 1);
        if (indegree.get(to) === 0) queue.push(to);
      }
    }
    const stuck = [...indegree.keys()].find((unit) => !done.has(unit) && unit.startsWith('g:'));
    if (stuck !== undefined) return stuck.slice(2);
  }
  return null;
}

/** The group whose box stands in for this node at the moment, if any. */
export function rolledUpGroupOf(
  graph: Graph,
  nodeId: NodeId,
  display: ReadonlyMap<GroupId, GroupDisplay> = groupDisplay(graph),
): NodeGroup | undefined {
  const around = graph.groupOf(nodeId);
  if (around === undefined) return undefined;
  const chain = graph.groupChain(around.id);
  for (let i = chain.length - 1; i >= 0; i--) {
    if (display.get(chain[i]!.id) === 'box') return chain[i];
  }
  return undefined;
}

/** Whether the group is drawn as one box right now. */
export function isRolledUp(graph: Graph, group: NodeGroup): boolean {
  return groupDisplay(graph).get(group.id) === 'box';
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
  const base = endName(graph, group.id);
  // A group round a group often ends where the inner one does; two frames
  // both called "Bore group" say nothing about which is which, so the later
  // of any that share a name is numbered.
  const sharing = graph
    .allGroups()
    .filter((other) => other.label === undefined && endName(graph, other.id) === base)
    .map((other) => other.id);
  const index = sharing.indexOf(group.id);
  return index <= 0 ? base : `${base} ${index + 1}`;
}

function endName(graph: Graph, groupId: GroupId): string {
  const all = graph.nodesIn(groupId);
  const members = new Set(all);
  const order = graph.topologicalOrder().filter((id) => members.has(id));
  const ends = order.filter((id) => graph.outgoingEdges(id).every((edge) => !members.has(edge.to.node)));
  const last = ends[ends.length - 1] ?? all[0];
  return last === undefined ? 'Group' : `${nameOf(graph, last)} group`;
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
  const members = new Set(graph.nodesIn(group.id));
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
      // An avatar's link is not drawn and not the person's to pull off, so a
      // box offers no port for it: a box of avatars would otherwise be a list
      // of rows saying "Avatar · Value".
      if (isAvatarLink(graph, edge)) continue;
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
      const leaving = wires.filter((edge) => edge.from.port === port.id && !members.has(edge.to.node));
      if (leaving.some((edge) => !isAvatarLink(graph, edge))) add(port.id);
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
 * Opens a group out, with its nodes gathered where its box was.
 *
 * Everything inside keeps its shape relative to everything else; the layout
 * then moves it from there, so it appears to unfold out of the box rather
 * than jump back to wherever it was when the box was shut.
 */
export function expandGroup(graph: Graph, groupId: GroupId): void {
  const group = graph.requireGroup(groupId);
  if (group.collapsed !== true) return;
  const nodes = graph.nodesIn(groupId);
  let left = Infinity;
  let top = Infinity;
  for (const id of nodes) {
    const at = graph.requireNode(id).position;
    left = Math.min(left, at.x);
    top = Math.min(top, at.y);
  }
  const dx = group.position.x - left;
  const dy = group.position.y - top;
  if (Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0)) {
    for (const id of nodes) {
      const at = graph.requireNode(id).position;
      graph.setPosition(id, { x: at.x + dx, y: at.y + dy });
    }
    const inner = (id: GroupId): NodeGroup[] => graph.childGroups(id).flatMap((child) => [child, ...inner(child.id)]);
    for (const child of inner(groupId)) {
      graph.setGroupPosition(child.id, { x: child.position.x + dx, y: child.position.y + dy });
    }
  }
  graph.setGroupCollapsed(groupId, false);
}
