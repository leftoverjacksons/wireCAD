import { AVATAR, avatarSource, isAvatar } from './avatars.js';
import {
  evaluateFormula,
  formulaNames,
  identifierOf,
  isReserved,
  parseFormula,
  renameInFormula,
} from './expression.js';
import type { Graph } from './graph.js';
import type { NodeId } from './types.js';

/**
 * Expressions and the parameters they name (`docs/expressions.md`).
 *
 * A formula names parameters; each name is a port on its Expression node.
 * Linking a name puts an avatar of the parameter beside the node and wires it
 * in: a short wire that shows what the formula reads, and the long link back
 * to the parameter hidden as an avatar's always is. Nobody wires it by hand.
 *
 * Everything here is in the graph's terms, so the node editor and the
 * `wirecad` command change formulas and parameters the same way.
 */

export const EXPRESSION = 'math.expression';
const NUMBER = 'math.number';
/** A node's width and a column gap, as the editor draws them, and an avatar's height. */
const FEEDER_OFFSET = 320;
const FEEDER_ROW = 90;

export function isExpression(graph: Graph, nodeId: NodeId): boolean {
  return graph.getNode(nodeId)?.type === EXPRESSION;
}

/** A labelled Number is a parameter, and a labelled Expression a derived value: both can be named. */
function isNamed(graph: Graph, nodeId: NodeId): boolean {
  const type = graph.getNode(nodeId)?.type;
  return type === NUMBER || type === EXPRESSION;
}

/**
 * Every named value, by the name a formula calls it: each parameter, then each
 * labelled expression. A derived value worked out once (*Tray width*) is read
 * by name like a parameter, so it is never written out twice.
 */
export function parametersByName(graph: Graph): Map<string, NodeId> {
  const named = new Map<string, NodeId>();
  const nodes = graph.allNodes();
  for (const node of [...nodes.filter((n) => n.type === NUMBER), ...nodes.filter((n) => n.type === EXPRESSION)]) {
    if (node.label === undefined) continue;
    const name = identifierOf(node.label);
    // Two of one name are refused when named; an older document that has them
    // links the first, rather than guessing which was meant.
    if (name !== '' && !named.has(name)) named.set(name, node.id);
  }
  return named;
}

/** Avatars that are there only to feed this expression: they go when it does. */
export function feedersOf(graph: Graph, expressionId: NodeId): NodeId[] {
  const feeders = new Set<NodeId>();
  for (const edge of graph.incomingEdges(expressionId)) {
    const from = edge.from.node;
    if (!isAvatar(graph, from)) continue;
    if (graph.outgoingEdges(from).every((out) => out.to.node === expressionId)) feeders.add(from);
  }
  return [...feeders];
}

/**
 * Links each unwired name in the expression that is a parameter's. Names wired
 * already, by hand or before, are left as they are. Returns how many it linked.
 */
export function linkExpression(graph: Graph, expressionId: NodeId): number {
  const node = graph.requireNode(expressionId);
  const parameters = parametersByName(graph);
  let linked = 0;
  const names = graph
    .schemaOf(expressionId)
    .inputs.map((port) => port.id)
    .filter((id) => id !== 'formula');
  for (const [index, name] of names.entries()) {
    if (graph.incomingEdge(expressionId, name) !== undefined) continue;
    const parameter = parameters.get(name);
    if (parameter === undefined) continue;
    // An expression naming itself, or one that reads it, would be a loop: the
    // name is left open, and evaluating says nothing is linked to it.
    if (graph.canConnect({ node: parameter, port: 'result' }, { node: expressionId, port: name }) !== null) continue;
    // One column left of the node, a row per name. Beside a node the person
    // placed, it is placed too, or the layout would put it wherever its own
    // rules say; beside one the layout places, the layout places it as well.
    const avatar = graph.addNode(AVATAR, {
      position: { x: node.position.x - FEEDER_OFFSET, y: node.position.y + index * FEEDER_ROW },
      ...(node.pinned === true ? { pinned: true } : {}),
    });
    graph.connect({ node: parameter, port: 'result' }, { node: avatar.id, port: 'value' });
    graph.connect({ node: avatar.id, port: 'result' }, { node: expressionId, port: name });
    linked++;
  }
  return linked;
}

export function linkAllExpressions(graph: Graph): number {
  let linked = 0;
  for (const node of graph.allNodes()) if (node.type === EXPRESSION) linked += linkExpression(graph, node.id);
  return linked;
}

/**
 * A new formula for the expression. Names it no longer reads lose their ports
 * and the wires into them, and feeders that fed only those go too; names it
 * now reads are linked to their parameters.
 */
export function setFormula(graph: Graph, expressionId: NodeId, formula: string): void {
  const keep = new Set(formulaNames(formula));
  const orphaned: NodeId[] = [];
  for (const edge of graph.incomingEdges(expressionId)) {
    if (edge.to.port === 'formula' || keep.has(edge.to.port)) continue;
    if (isAvatar(graph, edge.from.node)) orphaned.push(edge.from.node);
  }
  graph.setInput(expressionId, 'formula', formula);
  for (const avatar of orphaned) {
    if (graph.getNode(avatar) !== undefined && graph.outgoingEdges(avatar).length === 0) graph.removeNode(avatar);
  }
  linkExpression(graph, expressionId);
}

/** An Expression node holding the formula, its parameters linked. */
export function addExpression(
  graph: Graph,
  formula: string,
  options: { id?: NodeId; label?: string; position?: { x: number; y: number } } = {},
): NodeId {
  const node = graph.addNode(EXPRESSION, {
    ...(options.id === undefined ? {} : { id: options.id }),
    ...(options.label === undefined ? {} : { label: options.label }),
    ...(options.position === undefined ? {} : { position: options.position }),
    inputs: { formula },
  });
  linkExpression(graph, node.id);
  return node.id;
}

/** Why a parameter or expression may not be called this, or null: two must not share a name in a formula. */
export function parameterNameProblem(graph: Graph, nodeId: NodeId, label: string): string | null {
  if (!isNamed(graph, nodeId) || label.trim() === '') return null;
  const name = identifierOf(label);
  if (name === '') return `"${label}" has nothing a formula could call it by`;
  if (isReserved(name) || name === 'formula') return `"${name}" is a word formulas already use`;
  const other = parametersByName(graph).get(name);
  if (other !== undefined && other !== nodeId) {
    return `A formula would call this "${name}", as it already calls ${graph.getNode(other)?.label ?? other}`;
  }
  return null;
}

/**
 * Renames a node. A parameter's new name is written into every formula that
 * reads it, and its wires moved to the renamed ports, so nothing comes
 * unlinked; a name some formula was waiting for is linked. Returns why it was
 * refused, or null.
 */
export function renameNode(graph: Graph, nodeId: NodeId, label: string): string | null {
  const node = graph.requireNode(nodeId);
  const problem = parameterNameProblem(graph, nodeId, label);
  if (problem !== null) return problem;
  if (!isNamed(graph, nodeId)) {
    graph.setLabel(nodeId, label);
    return null;
  }

  const before = node.label === undefined ? '' : identifierOf(node.label);
  const after = label.trim() === '' ? '' : identifierOf(label);
  if (before !== '' && after !== '' && before !== after) {
    for (const expression of graph.allNodes()) {
      if (expression.type !== EXPRESSION) continue;
      const edge = graph.incomingEdge(expression.id, before);
      if (edge === undefined || readsFrom(graph, edge.from.node) !== nodeId) continue;
      const source = edge.from;
      const formula = String(graph.inputValue(expression.id, 'formula') ?? '');
      // The old port goes, taking its wire; the source is wired to the new one.
      graph.setInput(expression.id, 'formula', renameInFormula(formula, before, after));
      if (graph.incomingEdge(expression.id, after) === undefined) {
        graph.connect(source, { node: expression.id, port: after });
      }
    }
  }
  graph.setLabel(nodeId, label);
  linkAllExpressions(graph);
  return null;
}

/**
 * What a value works out to without a solve: a Number's own value, an
 * expression's from what it reads, an avatar's from its source. Null where
 * only a solve can say, such as a body's dimension wired in.
 */
export function valueOf(graph: Graph, nodeId: NodeId, path: Set<NodeId> = new Set()): number | null {
  const node = graph.getNode(nodeId);
  // The nodes on the way here, not every node visited: a value read twice
  // (Wall, directly and through Tray width) is read again, not given up on.
  if (node === undefined || path.has(nodeId)) return null;
  path.add(nodeId);
  try {
    return valueHere(graph, nodeId, path);
  } finally {
    path.delete(nodeId);
  }
}

function valueHere(graph: Graph, nodeId: NodeId, seen: Set<NodeId>): number | null {
  const node = graph.requireNode(nodeId);
  const from = (port: string): number | null => {
    const edge = graph.incomingEdge(nodeId, port);
    return edge === undefined ? null : valueOf(graph, edge.from.node, seen);
  };
  if (node.type === NUMBER) {
    return graph.incomingEdge(nodeId, 'value') === undefined ? Number(node.inputs.value ?? 0) : from('value');
  }
  if (isAvatar(graph, nodeId)) return from('value');
  if (node.type !== EXPRESSION) return null;
  try {
    const expr = parseFormula(String(node.inputs.formula ?? ''));
    const values = new Map<string, number>();
    for (const name of formulaNames(String(node.inputs.formula ?? ''))) {
      const value = from(name);
      if (value === null) return null;
      values.set(name, value);
    }
    return evaluateFormula(expr, (name) => values.get(name));
  } catch {
    return null;
  }
}

/** The named value a wire carries: the node itself, or the one an avatar shows. */
function readsFrom(graph: Graph, nodeId: NodeId): NodeId | null {
  if (isNamed(graph, nodeId)) return nodeId;
  if (isAvatar(graph, nodeId)) return avatarSource(graph, nodeId);
  return null;
}
