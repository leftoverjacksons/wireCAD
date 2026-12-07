import { bodyKey, bodyOf, type BodyKey } from './body.js';
import { originOf } from './bodies.js';
import type { Graph } from './graph.js';
import { PIECE_TYPE, pieceSource } from './pieces.js';
import type { NodeId } from './types.js';

/**
 * What colour a body is drawn in.
 *
 * A colour belongs to a body, not to a feature: set once, it stays through
 * every fillet, bore and move after, as the body's name does. So it is kept
 * where the body was born, found by the same walk back that finds its name,
 * and it reaches no hash — recolouring rebuilds nothing.
 *
 * A body cut out of another starts the colour of the one it was cut from: a
 * red block split in two is two red halves until one is told otherwise.
 */

/** The colour a body has when nothing has been said about it. */
export const DEFAULT_COLOUR = '#ff9900';

const HEX = /^#[0-9a-f]{6}$/;

/** A colour as the document keeps it, or null if it is not one. */
export function normaliseColour(text: string): string | null {
  const lower = text.trim().toLowerCase();
  return HEX.test(lower) ? lower : null;
}

/**
 * The colour given to a body, wherever it is now: anywhere along the chain
 * that carries it, so a ghost or a rolled-back view of it is the same colour.
 * Null when nothing has been said, here or in what it was cut from.
 */
export function givenColourOf(graph: Graph, body: BodyKey): string | null {
  const seen = new Set<NodeId>();
  let origin = originOf(graph, body);

  for (;;) {
    const { node } = bodyOf(origin);
    if (seen.has(node)) return null;
    seen.add(node);
    const found = graph.getNode(node);
    if (found === undefined) return null;
    const colour = found.appearance?.colour;
    if (colour !== undefined && normaliseColour(colour) !== null) return normaliseColour(colour);

    const parent = cutFrom(graph, node);
    if (parent === null) return null;
    origin = originOf(graph, parent);
  }
}

/** The colour a body is drawn in. */
export function colourOf(graph: Graph, body: BodyKey): string {
  return givenColourOf(graph, body) ?? DEFAULT_COLOUR;
}

/**
 * Colours the body born at `origin`; `undefined` hands it back to what it
 * would be otherwise — the default, or the colour of what it was cut from.
 */
export function setBodyColour(graph: Graph, origin: BodyKey, colour: string | undefined): void {
  const { node } = bodyOf(origin);
  if (graph.getNode(node) === undefined) return;
  if (colour === undefined) {
    graph.setAppearance(node, undefined);
    return;
  }
  const normal = normaliseColour(colour);
  if (normal === null) throw new Error(`Not a colour: ${colour}`);
  graph.setAppearance(node, { colour: normal });
}

/**
 * The body a node's bodies were cut out of, where they were: a piece hands on
 * one side of a split, and a node making several bodies from one makes them
 * all from the body it carries.
 */
function cutFrom(graph: Graph, nodeId: NodeId): BodyKey | null {
  let splitter: NodeId = nodeId;
  if (graph.getNode(nodeId)?.type === PIECE_TYPE) {
    const source = pieceSource(graph, nodeId);
    if (source === null) return null;
    splitter = source.node;
  }
  if (graph.getNode(splitter) === undefined) return null;

  const solids = graph
    .schemaOf(splitter)
    .outputs.filter((port) => port.type === 'geometry' && port.echoes === undefined);
  if (solids.length < 2) return null;

  const carried = graph
    .schemaOf(splitter)
    .inputs.find((port) => port.type === 'geometry' && port.keeps !== true);
  const wire = carried === undefined ? undefined : graph.incomingEdge(splitter, carried.id);
  return wire === undefined ? null : bodyKey(wire.from.node, wire.from.port);
}
