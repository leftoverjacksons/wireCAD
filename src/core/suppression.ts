import type { NodeStatus } from './evaluator.js';
import type { Graph } from './graph.js';
import { passThroughOf } from './rewire.js';
import type { EdgeId, NodeId, PortId } from './types.js';

/**
 * What a suppressed node turns off downstream, and which suppressed node it was.
 *
 * A suppressed node hands its input on through one output and nothing through
 * the rest; one with nothing to hand on hands on nothing at all. A node fed
 * nothing is skipped, or fails for want of an input, and hands on nothing in
 * its turn. Those are what it turned off: reached from it along wires that
 * carry nothing, and off for it.
 *
 * A node downstream that still evaluates — built on the body handed through,
 * as it was before the suppressed feature touched it — was not turned off, and
 * is not counted. Nor is a node that fails for its own reasons, with every
 * input it needs.
 */
export interface HeldBack {
  /** Each node turned off, and the suppressed node that did it. */
  readonly nodes: ReadonlyMap<NodeId, NodeId>;
  /** The wires that carry nothing because of it. */
  readonly edges: ReadonlySet<EdgeId>;
}

export function heldBack(
  graph: Graph,
  statusOf: (nodeId: NodeId) => NodeStatus | undefined,
): HeldBack {
  const nodes = new Map<NodeId, NodeId>();
  const edges = new Set<EdgeId>();

  for (const node of graph.allNodes()) {
    if (node.suppressed !== true) continue;

    const through = passThroughOf(graph, node.id);
    // What passes through is only what was handed in: an extrude's Target is
    // its way through, and an extrude making a new body has none wired, so
    // held back it hands on nothing at all.
    const carried =
      through !== null && graph.incomingEdge(node.id, through.input) !== undefined
        ? through.output
        : null;
    const empty = (nodeId: NodeId, carried: PortId | null): Set<PortId> =>
      new Set(
        graph
          .schemaOf(nodeId)
          // A node's own dimensions are still published while it is held back.
          .outputs.filter((port) => port.echoes === undefined && port.id !== carried)
          .map((port) => port.id),
      );

    const queue: Array<{ nodeId: NodeId; ports: Set<PortId> }> = [
      { nodeId: node.id, ports: empty(node.id, carried) },
    ];
    while (queue.length > 0) {
      const { nodeId, ports } = queue.shift()!;
      for (const edge of graph.outgoingEdges(nodeId)) {
        if (!ports.has(edge.from.port)) continue;
        const to = edge.to.node;
        const status = statusOf(to);
        if (status !== 'skipped' && status !== 'error') continue;
        if (edges.has(edge.id)) continue;
        edges.add(edge.id);
        // A suppressed node starved of its input is not turned off — it was
        // held back on purpose — but it hands nothing on, so what is after it
        // was turned off by this one all the same.
        if (graph.getNode(to)?.suppressed !== true) {
          if (nodes.has(to)) continue;
          nodes.set(to, node.id);
        }
        queue.push({ nodeId: to, ports: empty(to, null) });
      }
    }
  }

  return { nodes, edges };
}
