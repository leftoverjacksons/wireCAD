import type { Graph } from './graph.js';
import type { NodeId, PortId } from './types.js';

/**
 * A node per piece of a body cut in several.
 *
 * A split makes two bodies from one node, and everything the person handles is
 * per node: the eye, the name in the graph, the menu. Hiding a split hid both
 * halves, and showing it forced both back, the half a Move had already replaced
 * included. So each body a node makes alongside others is handed on through a
 * node of its own — a piece — and that is what is hidden, named, moved and
 * filleted. The splitting node does the cutting and is replaced on screen by
 * its pieces, as anything is by what is built on it.
 *
 * Underneath, a body is still a port (`BodyKey`); this is about what there is
 * to take hold of, not about the plumbing.
 */
export const PIECE_TYPE = 'solid.piece';

/** The outputs of a node that are bodies in their own right, in order. */
function bodyOutputs(graph: Graph, nodeId: NodeId): PortId[] {
  return graph
    .schemaOf(nodeId)
    .outputs.filter((port) => port.type === 'geometry' && port.echoes === undefined)
    .map((port) => port.id);
}

/** Whether a node makes several bodies, and so has its bodies handed on by pieces. */
export function makesPieces(graph: Graph, nodeId: NodeId): boolean {
  return graph.getNode(nodeId) !== undefined && bodyOutputs(graph, nodeId).length > 1;
}

/** The piece standing for each of a node's bodies, where one does. */
export function piecesOf(graph: Graph, nodeId: NodeId): Map<PortId, NodeId> {
  const pieces = new Map<PortId, NodeId>();
  for (const edge of graph.outgoingEdges(nodeId)) {
    if (graph.getNode(edge.to.node)?.type !== PIECE_TYPE) continue;
    if (!pieces.has(edge.from.port)) pieces.set(edge.from.port, edge.to.node);
  }
  return pieces;
}

/** The node a piece hands on a body of, and which of its outputs. */
export function pieceSource(graph: Graph, pieceId: NodeId): { node: NodeId; port: PortId } | null {
  if (graph.getNode(pieceId)?.type !== PIECE_TYPE) return null;
  const wire = graph.incomingEdge(pieceId, 'solid');
  return wire === undefined ? null : { node: wire.from.node, port: wire.from.port };
}

/** What a piece is called when nothing else is said: its side, Front or Back. */
export function defaultPieceName(graph: Graph, pieceId: NodeId): string {
  const source = pieceSource(graph, pieceId);
  if (source === null || graph.getNode(source.node) === undefined) return 'Piece';
  return graph.schemaOf(source.node).outputs.find((port) => port.id === source.port)?.label ?? source.port;
}

/**
 * Puts a piece after each of a node's bodies that has none, and moves what
 * was reading that body onto the piece, so it reads the same body as before.
 * Each is named as `names` says, or by its side. Returns the pieces made.
 */
export function addPieces(
  graph: Graph,
  nodeId: NodeId,
  names: Readonly<Record<PortId, string>> = {},
): NodeId[] {
  if (!makesPieces(graph, nodeId)) return [];
  const have = piecesOf(graph, nodeId);
  const made: NodeId[] = [];
  const schema = graph.schemaOf(nodeId);
  const at = graph.requireNode(nodeId).position;

  for (const [index, port] of bodyOutputs(graph, nodeId).entries()) {
    if (have.has(port)) continue;
    const readers = graph.outgoingEdges(nodeId).filter((edge) => edge.from.port === port);
    const side = schema.outputs.find((output) => output.id === port)?.label ?? port;
    const name = names[port]?.trim();
    const piece = graph.addNode(PIECE_TYPE, {
      label: name === undefined || name === '' ? side : name,
      position: { x: at.x + 260, y: at.y + index * 90 },
    });
    for (const edge of readers) {
      graph.disconnect(edge.id);
      graph.connect({ node: piece.id, port: 'solid' }, edge.to);
    }
    graph.connect({ node: nodeId, port }, { node: piece.id, port: 'solid' });
    made.push(piece.id);
  }
  return made;
}

/**
 * Gives every node that makes several bodies its pieces: a document saved
 * before pieces existed has its split's bodies read directly. The names such
 * a split kept for its halves become the pieces' names, and are cleared from
 * it, so a name has one home. Returns whether anything changed.
 */
export function ensurePieces(graph: Graph): boolean {
  let changed = false;
  for (const node of graph.allNodes()) {
    if (!makesPieces(graph, node.id)) continue;
    const names: Record<PortId, string> = {};
    const inputs = graph.schemaOf(node.id).inputs;
    for (const port of bodyOutputs(graph, node.id)) {
      const slot = `${port}Name`;
      if (!inputs.some((input) => input.id === slot)) continue;
      const value = graph.inputValue(node.id, slot);
      if (typeof value === 'string' && value.trim() !== '') names[port] = value;
    }
    const made = addPieces(graph, node.id, names);
    if (made.length === 0) continue;
    changed = true;
    for (const port of Object.keys(names)) graph.setInput(node.id, `${port}Name`, '');
    // A split hidden or shown by hand was so for both its halves: each piece
    // is now, and the split itself has nothing of its own to show.
    const visible = graph.requireNode(node.id).visible;
    if (visible !== undefined) {
      for (const piece of made) graph.setVisibility(piece, visible);
      graph.setVisibility(node.id, undefined);
    }
  }
  return changed;
}
