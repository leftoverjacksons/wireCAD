import type { Graph } from './graph.js';
import type { Edge, NodeId } from './types.js';

/**
 * Avatars: a Number, or an Expression's result, shown again elsewhere in the graph.
 *
 * A parameter belongs somewhere tidy, beside the others; what it drives can be
 * anywhere. A wire from one to the other crosses the whole graph, and a dozen
 * of them make it unreadable. An avatar stands where the value is used and
 * reads its parameter through an ordinary edge that the editor does not draw.
 *
 * The link is a real edge, not a reference kept on the side, so evaluation
 * order, caching, undo and saved files need nothing new. What is new is only
 * how it is shown, and that it cannot be pulled off by hand: an avatar is its
 * parameter, or it is nothing.
 */

export const AVATAR = 'math.avatar';
const NUMBER = 'math.number';
// Not imported from formulas.ts, which imports this file.
const EXPRESSION = 'math.expression';

export function isAvatar(graph: Graph, nodeId: NodeId): boolean {
  return graph.getNode(nodeId)?.type === AVATAR;
}

/** The wire an avatar reads its parameter through, which is not drawn. */
export function isAvatarLink(graph: Graph, edge: Edge): boolean {
  return edge.to.port === 'value' && isAvatar(graph, edge.to.node);
}

/** The parameter an avatar shows, or null once it has gone. */
export function avatarSource(graph: Graph, avatarId: NodeId): NodeId | null {
  return graph.incomingEdge(avatarId, 'value')?.from.node ?? null;
}

export function avatarsOf(graph: Graph, nodeId: NodeId): NodeId[] {
  return graph
    .outgoingEdges(nodeId)
    .filter((edge) => isAvatarLink(graph, edge))
    .map((edge) => edge.to.node);
}

/**
 * What a new avatar made from this node would show: a Number or an
 * Expression itself, or what an avatar already shows — an avatar of an avatar
 * is one more of its source's, not a chain of them.
 */
export function avatarRoot(graph: Graph, nodeId: NodeId): NodeId | null {
  const node = graph.getNode(nodeId);
  if (node === undefined) return null;
  if (node.type === NUMBER || node.type === EXPRESSION) return nodeId;
  if (node.type === AVATAR) return avatarSource(graph, nodeId);
  return null;
}

/** The name an avatar goes by, which is its parameter's. */
export function avatarName(graph: Graph, avatarId: NodeId): string {
  const source = avatarSource(graph, avatarId);
  if (source === null) return 'Avatar of nothing';
  const node = graph.getNode(source);
  if (node?.label !== undefined) return node.label;
  // An unnamed expression is known by what it works out.
  if (node?.type === EXPRESSION) return `= ${String(graph.inputValue(source, 'formula') ?? '')}`;
  return graph.schemaOf(source).label;
}

/**
 * What an avatar shows, without waiting for a solve: its source's value. A
 * Number's is its own; an expression's needs what it reads, so the caller who
 * can work that out passes `read` (`valueOf` in formulas.ts).
 */
export function avatarReading(
  graph: Graph,
  avatarId: NodeId,
  read: (graph: Graph, nodeId: NodeId) => number | null = ownValue,
): string {
  const source = avatarSource(graph, avatarId);
  if (source === null) return '—';
  const value = read(graph, source);
  // Driven by something only a solve can answer, such as a body's dimension.
  if (value === null) return 'wired';
  return String(Math.round(value * 1e6) / 1e6);
}

function ownValue(graph: Graph, nodeId: NodeId): number | null {
  if (graph.getNode(nodeId)?.type !== NUMBER || graph.incomingEdge(nodeId, 'value') !== undefined) return null;
  return Number(graph.inputValue(nodeId, 'value') ?? 0);
}

/** Adds an avatar of the node's parameter at the given place, pinned there. */
export function makeAvatar(graph: Graph, nodeId: NodeId, position: { x: number; y: number }): NodeId {
  const root = avatarRoot(graph, nodeId);
  if (root === null) throw new Error(`Node ${nodeId} has no value to show elsewhere`);
  const avatar = graph.addNode(AVATAR, { position, pinned: true });
  graph.connect({ node: root, port: 'result' }, { node: avatar.id, port: 'value' });
  return avatar.id;
}
