import type { NodeId, PortId } from './types.js';

/**
 * One body on screen: a node's output port, not the node.
 *
 * Most nodes make one body, which is why a node id served for so long. A split
 * makes two from one node, and each is a separate thing to pick, select, fillet
 * or hide behind its own consumers, so whatever names a body names the port.
 *
 * Branded so that the compiler, not a test, finds the place that passes a bare
 * node id where a body is meant.
 */
export type BodyKey = string & { readonly __body: unique symbol };

export interface BodyRef {
  readonly node: NodeId;
  readonly port: PortId;
}

export function bodyKey(node: NodeId, port: PortId): BodyKey {
  return `${node}/${port}` as BodyKey;
}

export function bodyOf(key: BodyKey): BodyRef {
  // Node ids never hold a slash, so the first one is the boundary.
  const at = key.indexOf('/');
  return { node: key.slice(0, at), port: key.slice(at + 1) };
}

/**
 * The input a node keeps a name for one of its bodies in, where it has one: a
 * split names its two halves apart, which one label on the node cannot.
 */
export function bodyNamePort(port: PortId): PortId {
  return `${port}Name`;
}

export function nodeOfBody(key: BodyKey): NodeId {
  return bodyOf(key).node;
}
