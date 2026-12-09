import { bodyKey, type BodyKey } from './body.js';
import type { Graph } from './graph.js';
import type { NodeId, PortDef, PortId } from './types.js';

/**
 * What the viewport draws, and why.
 *
 * The rule the model runs on is one sentence: a body is drawn unless something
 * downstream consumes it to make geometry. A body is one output of a node, not
 * the node: the two halves of a split are consumed, and so replaced, apart. Everything else here is
 * that sentence with two exceptions — a node somebody asked to see, and a view
 * rolled back to an earlier point in the history.
 *
 * Rolling back is not a recomputation. Every node's output is a value that
 * already exists after a solve, so the block before the bore did not stop
 * existing when the bore was cut: the whole history is present at once, and
 * "roll back to N" is the single addition that everything downstream of N is
 * treated as absent. That is what puts N's own result back on screen.
 */

export type DisplayMode =
  /** Drawn as the model itself. */
  | 'model'
  /** Drawn as an outline: what is built on the point being looked at. */
  | 'outline'
  /** On screen only because something asked for it. */
  | 'asked';

export interface Shown {
  nodeId: NodeId;
  /** The output whose geometry is drawn. */
  portId: PortId;
  kind: 'solid' | 'sketch';
  mode: DisplayMode;
}

export interface DisplayOptions {
  /** Nodes to keep on screen although something downstream has replaced them. */
  pinned?: ReadonlySet<NodeId>;
  /** The point in the history the view is rolled back to, if it is. */
  rolledBackTo?: NodeId | null;
}

/**
 * Whether what reads a body on this input stands in for it: it makes geometry,
 * and does not merely read the body to make some of its own.
 */
export function replaces(graph: Graph, nodeId: NodeId, inputPort: PortId): boolean {
  const schema = graph.schemaOf(nodeId);
  if (schema.inputs.find((port) => port.id === inputPort)?.keeps === true) return false;
  return schema.outputs.some((port) => port.type === 'geometry');
}

/** The outputs whose geometry a node is drawn by: none, one, or one per piece. */
export function displayablesOf(graph: Graph, nodeId: NodeId): PortDef[] {
  // A profile that has already been extruded is scaffolding rather than a body,
  // so one rule covers sketches and solids alike.
  return graph
    .schemaOf(nodeId)
    .outputs.filter((port) => port.type === 'sketch' || port.type === 'geometry');
}

/**
 * Everything a view rolled back to `marker` treats as not having happened.
 *
 * Downstream of the marker, to begin with. But also whatever was only ever
 * drawn *for* something downstream, and made after the marker: the circle a
 * bore is cut with is not part of the model before the bore — it exists for
 * the bore, and with the bore absent it would otherwise reappear as a ring
 * floating in space, because nothing is left consuming it.
 *
 * What was made before the marker happened before it, whatever it went on to
 * be used for: a plate built first and only joined to a boss later is still
 * the plate when the view goes back to the boss. The graph has no clock, so
 * "before" is the order the nodes were added in, which is the order the
 * document keeps them in.
 *
 * Repeated passes, because a node is only left unused once everything reading
 * it is, and that can become true late.
 */
export function absentAt(graph: Graph, marker: NodeId): Set<NodeId> {
  const absent = graph.downstreamOf(marker);
  const nodes = graph.allNodes();
  const made = nodes.findIndex((node) => node.id === marker);
  const earlier = new Set(nodes.slice(0, made).map((node) => node.id));

  let changed = true;
  while (changed) {
    changed = false;
    for (const node of graph.allNodes()) {
      if (node.id === marker || absent.has(node.id) || earlier.has(node.id)) continue;

      const displayables = displayablesOf(graph, node.id);
      if (displayables.length === 0) continue;

      // A node is left unused only when every body it makes is: one half of a
      // split that nothing reads still stands on its own.
      const unused = displayables.every((displayable) => {
        const consumers = graph
          .outgoingEdges(node.id)
          .filter((edge) => edge.from.port === displayable.id);
        // Nothing was reading it in the first place, so it stands on its own.
        return consumers.length > 0 && consumers.every((edge) => absent.has(edge.to.node));
      });
      if (!unused) continue;

      absent.add(node.id);
      changed = true;
    }
  }

  return absent;
}

export function planDisplay(graph: Graph, options: DisplayOptions = {}): Map<BodyKey, Shown> {
  return plan(graph, options, null);
}

/**
 * What a node's flag should become for it to be drawn or not: no flag at all
 * when that is what the automatic rule would do anyway.
 *
 * A flag that only repeats the rule is not harmless. Hidden and shown again,
 * a body pinned "shown" stays on screen after a later Move has replaced it,
 * and then there are two of it with nothing to say why.
 */
export function visibilityFor(
  graph: Graph,
  nodeId: NodeId,
  drawn: boolean,
  rolledBackTo: NodeId | null = null,
): boolean | undefined {
  const byRule = [...plan(graph, { rolledBackTo }, nodeId).values()].some(
    (shown) => shown.nodeId === nodeId && shown.mode === 'model',
  );
  return byRule === drawn ? undefined : drawn;
}

/** `unflagged` is drawn as if nothing had been said about it. */
function plan(graph: Graph, options: DisplayOptions, unflagged: NodeId | null): Map<BodyKey, Shown> {
  const pinned = options.pinned ?? new Set<NodeId>();
  const marker = options.rolledBackTo ?? null;

  // A marker on a node that has since gone is no marker at all.
  const at = marker !== null && graph.getNode(marker) !== undefined ? marker : null;
  const absent = at === null ? new Set<NodeId>() : absentAt(graph, at);

  const plan = new Map<BodyKey, Shown>();

  for (const node of graph.allNodes()) {
    for (const displayable of displayablesOf(graph, node.id)) {
      // A solid is replaced only by something that makes geometry out of it. A
      // query node such as face.plane reads the solid without standing in for
      // it, so the body it reads must stay on screen.
      const replacing = graph
        .outgoingEdges(node.id)
        .filter((edge) => edge.from.port === displayable.id)
        .filter((edge) => replaces(graph, edge.to.node, edge.to.port));

      // An explicit flag on the node overrides the guess in either direction.
      const flag = node.id === unflagged ? undefined : node.visible;
      const wanted = (replaced: boolean): boolean =>
        flag !== false && (flag === true || !replaced);

      const beyond = absent.has(node.id);
      // The node being looked at is drawn whatever its own flag says. Hiding a
      // result answers the question "is this in the way of the model"; rolling
      // back to it is asking to see that feature, and a view that answers by
      // showing nothing is answering a question nobody asked.
      const model =
        node.id === at ||
        (!beyond && wanted(replacing.some((edge) => !absent.has(edge.to.node))));
      // Only what would be the model if nothing were rolled back gets an
      // outline. Outlining every node in the cone would draw the same body
      // several times over, each one a feature's worth different from the last.
      const outline = beyond && wanted(replacing.length > 0);

      const mode: DisplayMode | null = model
        ? 'model'
        : outline
          ? 'outline'
          : pinned.has(node.id)
            ? 'asked'
            : null;
      if (mode === null) continue;

      plan.set(bodyKey(node.id, displayable.id), {
        nodeId: node.id,
        portId: displayable.id,
        kind: displayable.type === 'sketch' ? 'sketch' : 'solid',
        mode,
      });
    }
  }

  return plan;
}
