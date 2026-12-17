import type { Graph } from './graph.js';
import type { NodeId, PortId, Value } from './types.js';

/**
 * The lists a feature keeps of what it acts on — a fillet's edges, a shell's
 * open faces — held by the feature node itself, and brought out as a node of
 * their own only when wanted.
 *
 * A node per list was clutter: every fillet came with an Edge Selection beside
 * it that nobody had asked to see. Folded, the numbers are an input of the
 * feature, shown as one row with a count. Expanded, they are a selection node
 * wired into that row, to be looked at or wired elsewhere; folding takes the
 * numbers back and the node away. Either way the feature reads the same
 * numbers, so neither changes the model.
 */
export interface FoldableList {
  /** The input the list is wired into when it is out. */
  port: PortId;
  /** The node it is brought out as. */
  nodeType: string;
  /** That node's own input, which holds the numbers. */
  refsPort: PortId;
  /** Numbers per item, each after its name if it has one. */
  stride: number;
  /** One item, in words. */
  noun: string;
  /** The entries as the feature holds them itself. */
  read(graph: Graph, nodeId: NodeId): RefEntry[];
  /** Gives the feature these entries to hold. */
  write(graph: Graph, nodeId: NodeId, refs: readonly RefEntry[]): void;
}

/** A stored reference's parts: the name of what it refers to (`docs/naming.md`), and numbers. */
export type RefEntry = number | string;

function entries(value: Value | undefined): RefEntry[] {
  return Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry : Number(entry))) : [];
}

/** How many items a list of entries holds: a name is part of the item it comes before. */
export function itemCount(refs: readonly RefEntry[], stride: number): number {
  return Math.floor(refs.filter((entry) => typeof entry === 'number').length / stride);
}

const EDGE_LIST: Omit<FoldableList, 'noun'> = {
  port: 'edges',
  nodeType: 'edge.selection',
  refsPort: 'refs',
  stride: 7,
  read: (graph, nodeId) => entries(graph.inputValue(nodeId, 'edges')),
  write: (graph, nodeId, refs) => graph.setInput(nodeId, 'edges', [...refs]),
};

/** A shell's open faces: the first in four ports of its own, which older files have, then the rest. */
const FACE_LIST: FoldableList = {
  port: 'open',
  nodeType: 'face.selection',
  refsPort: 'refs',
  stride: 4,
  noun: 'face',
  read: (graph, nodeId) => [
    Number(graph.inputValue(nodeId, 'nx') ?? 0),
    Number(graph.inputValue(nodeId, 'ny') ?? 0),
    Number(graph.inputValue(nodeId, 'nz') ?? -1),
    Number(graph.inputValue(nodeId, 'rank') ?? 0),
    ...entries(graph.inputValue(nodeId, 'faces')),
  ],
  write: (graph, nodeId, refs) => {
    // A shell leaves at least one face open; an empty list keeps the one it had.
    if (refs.length < 4) return;
    graph.setInput(nodeId, 'nx', refs[0]!);
    graph.setInput(nodeId, 'ny', refs[1]!);
    graph.setInput(nodeId, 'nz', refs[2]!);
    graph.setInput(nodeId, 'rank', refs[3]!);
    graph.setInput(nodeId, 'faces', [...refs.slice(4)]);
  },
};

const LISTS: Readonly<Record<string, FoldableList>> = {
  'solid.fillet': { ...EDGE_LIST, noun: 'edge' },
  'solid.chamfer': { ...EDGE_LIST, noun: 'edge' },
  'solid.shell': FACE_LIST,
};

/** The list a node keeps on this input, if it keeps one there. */
export function foldableList(graph: Graph, nodeId: NodeId, port: PortId): FoldableList | null {
  const type = graph.getNode(nodeId)?.type;
  const list = type === undefined ? undefined : LISTS[type];
  return list !== undefined && list.port === port ? list : null;
}

/** The node a list is out as, if it is out. */
export function expandedList(graph: Graph, nodeId: NodeId, port: PortId): NodeId | null {
  const list = foldableList(graph, nodeId, port);
  if (list === null) return null;
  const wire = graph.incomingEdge(nodeId, port);
  if (wire === undefined || graph.getNode(wire.from.node)?.type !== list.nodeType) return null;
  return wire.from.node;
}

/** The numbers the node acts on: those of the list wired in, or its own. */
export function listRefs(graph: Graph, nodeId: NodeId, port: PortId): RefEntry[] {
  const list = foldableList(graph, nodeId, port);
  if (list === null) return [];
  const wire = graph.incomingEdge(nodeId, port);
  if (wire === undefined) return list.read(graph, nodeId);
  if (graph.getNode(wire.from.node)?.type !== list.nodeType) return [];
  return entries(graph.inputValue(wire.from.node, list.refsPort));
}

/** The list a node of this type keeps, if any: where it lives and how it is laid out. */
export function listOfNode(graph: Graph, nodeId: NodeId): FoldableList | null {
  const type = graph.getNode(nodeId)?.type;
  return type === undefined ? null : (LISTS[type] ?? null);
}

/**
 * Gives the node these numbers to act on, wherever its list is: in the node
 * wired in when the list is out, or in the node itself when it is folded.
 */
export function setListRefs(graph: Graph, nodeId: NodeId, port: PortId, refs: readonly RefEntry[]): void {
  const list = foldableList(graph, nodeId, port);
  if (list === null) return;
  const out = expandedList(graph, nodeId, port);
  if (out !== null) {
    graph.setInput(out, list.refsPort, [...refs]);
    return;
  }
  // Wired from anything else, the list is not this node's to change.
  if (graph.incomingEdge(nodeId, port) !== undefined) return;
  list.write(graph, nodeId, refs);
}

/** "3 edges", as the row says it. */
export function describeList(graph: Graph, nodeId: NodeId, port: PortId): string {
  const list = foldableList(graph, nodeId, port);
  if (list === null) return '';
  const count = itemCount(listRefs(graph, nodeId, port), list.stride);
  return `${count} ${list.noun}${count === 1 ? '' : 's'}`;
}

/** Brings a folded list out as a node wired into the feature. Returns that node. */
export function expandList(graph: Graph, nodeId: NodeId, port: PortId): NodeId | null {
  const list = foldableList(graph, nodeId, port);
  if (list === null || graph.incomingEdge(nodeId, port) !== undefined) return null;
  const refs = list.read(graph, nodeId);
  const at = graph.requireNode(nodeId).position;
  const count = itemCount(refs, list.stride);
  const node = graph.addNode(list.nodeType, {
    inputs: { [list.refsPort]: refs },
    label: `${count} ${list.noun}${count === 1 ? '' : 's'}`,
    position: { x: at.x - 260, y: at.y + 60 },
  });
  const output = graph.schemaOf(node.id).outputs[0]!.id;
  graph.connect({ node: node.id, port: output }, { node: nodeId, port });
  return node.id;
}

/**
 * Why a list that is out cannot fold back, or null when it can. A list that
 * something else reads as well would be taken from under that too.
 */
export function foldRefusal(graph: Graph, nodeId: NodeId, port: PortId): string | null {
  const out = expandedList(graph, nodeId, port);
  if (out === null) return 'The list is not out as a node';
  const readers = graph.outgoingEdges(out).filter((edge) => edge.to.node !== nodeId || edge.to.port !== port);
  if (readers.length > 0) {
    return `Its node feeds ${readers.length} other input${readers.length === 1 ? '' : 's'} as well`;
  }
  if (graph.incomingEdges(out).length > 0) return 'Its node is fed by a wire, not a list of its own';
  return null;
}

/** Takes a list that is out back into the feature, and its node away. Returns whether it did. */
export function foldList(graph: Graph, nodeId: NodeId, port: PortId): boolean {
  if (foldRefusal(graph, nodeId, port) !== null) return false;
  const list = foldableList(graph, nodeId, port)!;
  const out = expandedList(graph, nodeId, port)!;
  const refs = entries(graph.inputValue(out, list.refsPort));
  graph.removeNode(out);
  list.write(graph, nodeId, refs);
  return true;
}

/**
 * Folds every list that can be: a document saved when every fillet came with
 * an Edge Selection node has them taken in when it opens. Returns how many.
 */
export function foldAllLists(graph: Graph): number {
  let folded = 0;
  for (const node of graph.allNodes()) {
    const type = LISTS[node.type];
    if (type === undefined) continue;
    if (foldList(graph, node.id, type.port)) folded += 1;
  }
  return folded;
}
