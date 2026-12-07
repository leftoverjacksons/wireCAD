import { bodyKey, bodyNamePort, bodyOf, type BodyKey } from './body.js';
import { absentAt, replaces } from './display.js';
import type { Graph } from './graph.js';
import { PIECE_TYPE, defaultPieceName } from './pieces.js';
import type { NodeId, PortDef } from './types.js';

/**
 * Which bodies the design has, and what each one is called.
 *
 * A body is not a node. It is born somewhere — an extrude making a new body,
 * one side of a split — and carried on through every feature that modifies it,
 * so the block that was filleted and then bored is still one body, three
 * nodes later. What the structure lists is the body, and what it calls it is
 * where it was born.
 *
 * Worked out from the graph alone, not from what is on screen: a body hidden
 * with the eye is still part of the design, and still listed.
 */

export interface BodyEntry {
  /** Where the body is now: the output it is drawn from. */
  body: BodyKey;
  /** Where it was born. Its identity, as long as the chain between holds. */
  origin: BodyKey;
  name: string;
  /** Hidden with the eye. Still part of the design, so still listed. */
  hidden: boolean;
}

/** A node's solid outputs, leaving out those that only repeat an input. */
function solidOutputs(graph: Graph, nodeId: NodeId): PortDef[] {
  return graph
    .schemaOf(nodeId)
    .outputs.filter((port) => port.type === 'geometry' && port.echoes === undefined);
}

/**
 * Where a body was born, found by walking back along what carried it.
 *
 * A node carries the body arriving on its first solid input — the convention
 * the rest of the program already relies on: what a feature works *on* is
 * listed before what it works *with*, so a cut's target is carried and its
 * tool is consumed. A body is born at a node that has no such input wired, at
 * a piece (each half of a split is new, and handed on by a piece of its own),
 * at one that makes several bodies out of one where no piece stands for them,
 * at an extrude making a new body, which ignores any target it was given.
 */
export function originOf(graph: Graph, body: BodyKey): BodyKey {
  let current = body;
  const seen = new Set<BodyKey>();

  while (!seen.has(current)) {
    seen.add(current);
    const { node } = bodyOf(current);
    if (graph.getNode(node) === undefined) return current;
    // A piece stands for one body of several cut from one: that body starts here.
    if (graph.getNode(node)?.type === PIECE_TYPE) return current;
    if (solidOutputs(graph, node).length > 1) return current;
    if (graph.inputValue(node, 'operation') === 'New body') return current;

    // An input that only reads is not carried: what the node makes is new.
    const carried = graph
      .schemaOf(node)
      .inputs.find((port) => port.type === 'geometry' && port.keeps !== true);
    const wire = carried === undefined ? undefined : graph.incomingEdge(node, carried.id);
    if (wire === undefined) return current;
    current = bodyKey(wire.from.node, wire.from.port);
  }

  // A cycle cannot be built, but if one were, the body is where the walk began.
  return body;
}

/**
 * What a body is called: the name given it where it was born, if one was;
 * otherwise where it was born, and which side when that made several.
 */
export function nameOf(graph: Graph, origin: BodyKey): string {
  const { node, port } = bodyOf(origin);
  const found = graph.getNode(node);
  if (found === undefined) return node;
  const given = givenName(graph, origin);
  if (given !== null) return given;
  const name = found.label ?? graph.schemaOf(node).label;
  const outputs = solidOutputs(graph, node);
  if (outputs.length < 2) return name;
  return `${name} · ${outputs.find((output) => output.id === port)?.label ?? port}`;
}

/** The name a body was given where it was born, if its node keeps one and it is set. */
export function givenName(graph: Graph, origin: BodyKey): string | null {
  const { node, port } = bodyOf(origin);
  if (graph.getNode(node) === undefined) return null;
  const slot = bodyNamePort(port);
  if (!graph.schemaOf(node).inputs.some((input) => input.id === slot)) return null;
  const value = graph.inputValue(node, slot);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Renames a body, where it was born. A node that keeps names for its bodies
 * apart — a split — has the one for this body set; any other has its label
 * set, which is the body's name already. An empty name hands it back to the
 * default.
 */
export function renameBody(graph: Graph, origin: BodyKey, name: string): void {
  const { node, port } = bodyOf(origin);
  if (graph.getNode(node) === undefined) return;
  // A piece left without a name is called by its side, not by "Piece".
  if (graph.getNode(node)?.type === PIECE_TYPE) {
    graph.setLabel(node, name.trim() === '' ? defaultPieceName(graph, node) : name.trim());
    return;
  }
  const slot = bodyNamePort(port);
  if (graph.schemaOf(node).inputs.some((input) => input.id === slot)) {
    graph.setInput(node, slot, name.trim());
    return;
  }
  graph.setLabel(node, name.trim() === '' ? undefined : name.trim());
}

/**
 * Every body in the design, in the order they were born.
 *
 * A body is a solid output nothing downstream turns into another solid. One
 * read by something that only measures it — a face to sketch on — is still a
 * body in its own right.
 *
 * Rolled back to a node, the design is what it was there: what comes after
 * has not happened, so its bodies are not listed, and a body it went on to
 * change is listed as it stood. The same nodes count as absent here as in the
 * view (`absentAt`), or the list and the screen disagree.
 */
export function bodiesOf(graph: Graph, rolledBackTo: NodeId | null = null): BodyEntry[] {
  const nodes = graph.allNodes();
  const order = new Map(nodes.map((node, index) => [node.id, index]));
  const entries: BodyEntry[] = [];
  const at = rolledBackTo !== null && graph.getNode(rolledBackTo) !== undefined ? rolledBackTo : null;
  const absent = at === null ? new Set<NodeId>() : absentAt(graph, at);

  for (const node of nodes) {
    if (absent.has(node.id)) continue;
    for (const port of solidOutputs(graph, node.id)) {
      const replaced = graph
        .outgoingEdges(node.id)
        .filter((edge) => edge.from.port === port.id)
        .some((edge) => !absent.has(edge.to.node) && replaces(graph, edge.to.node, edge.to.port));
      if (replaced) continue;

      const body = bodyKey(node.id, port.id);
      const origin = originOf(graph, body);
      entries.push({ body, origin, name: nameOf(graph, origin), hidden: node.visible === false });
    }
  }

  // By the node each was born at, and then by the order of that node's
  // outputs: the two halves of a split stay Front then Back, whichever of them
  // was worked on last.
  const born = (entry: BodyEntry): [number, number] => {
    const { node, port } = bodyOf(entry.origin);
    const outputs = graph.getNode(node) === undefined ? [] : solidOutputs(graph, node);
    return [order.get(node) ?? 0, outputs.findIndex((output) => output.id === port)];
  };
  return entries.sort((a, b) => {
    const [nodeA, portA] = born(a);
    const [nodeB, portB] = born(b);
    return nodeA - nodeB || portA - portB;
  });
}
