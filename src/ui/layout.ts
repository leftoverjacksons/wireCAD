import type { Graph } from '../core/graph.js';
import { isRolledUp } from '../core/groups.js';
import type { NodeId } from '../core/types.js';
import { COLUMN_GAP, NODE_WIDTH, ROW_GAP, inputPortY, nodeHeight, outputPortY } from './metrics.js';
import { rollupBox, unitOfGroup } from './rollup.js';

/**
 * Layered left-to-right placement: a node sits one column right of its
 * deepest producer, so wires always flow forwards and the graph reads as an
 * ordered feature history.
 */
export function autoLayout(graph: Graph): void {
  const order = graph.topologicalOrder();

  const depth = new Map<NodeId, number>();
  for (const nodeId of order) {
    let deepest = 0;
    for (const edge of graph.incomingEdges(nodeId)) {
      deepest = Math.max(deepest, (depth.get(edge.from.node) ?? 0) + 1);
    }
    depth.set(nodeId, deepest);
  }

  const columns = new Map<number, NodeId[]>();
  for (const nodeId of order) {
    const column = depth.get(nodeId) ?? 0;
    const bucket = columns.get(column);
    if (bucket === undefined) columns.set(column, [nodeId]);
    else bucket.push(nodeId);
  }

  for (const [column, nodeIds] of columns) {
    let y = 0;
    for (const nodeId of nodeIds) {
      graph.setPosition(nodeId, { x: column * (NODE_WIDTH + COLUMN_GAP), y });
      y += nodeHeight(graph.schemaOf(nodeId)) + ROW_GAP;
    }
  }
}

/** Free space to the right of everything placed so far. */
export function nextFreePosition(graph: Graph): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const node of graph.allNodes()) {
    x = Math.max(x, node.position.x);
    y = Math.max(y, node.position.y);
  }
  return graph.nodeCount === 0 ? { x: 0, y: 0 } : { x: x + NODE_WIDTH + COLUMN_GAP, y };
}

// ------------------------------------------------------------ the live layout

type Position = { x: number; y: number };

/** One column step: a node's width and the gap a wire runs across. */
const STEP = NODE_WIDTH + COLUMN_GAP;
/**
 * How hard a wire to a pinned node pulls on the node at its other end. A pin
 * is somewhere the person put one node; at full strength its wires would drag
 * the whole chain after it to straighten themselves, and the rest of the graph
 * would chase the node instead of making room for it.
 */
const TO_PINNED = 0.12;
/** A pinned node does not move; its weight makes the arithmetic agree. */
const FIXED = 1e6;
/** Rounds of ordering and relaxing; the layout has settled well before this. */
const ROUNDS = 40;

export interface LayoutOptions {
  /**
   * Positions to hold as if pinned, such as a node being dragged right now.
   * A rolled-up group is held by `unitOfGroup(its id)`.
   */
  hold?: ReadonlyMap<string, Position>;
  /**
   * Nodes that have never been laid out. Where they are is wherever they were
   * dropped when made, which says nothing about where they belong, so they are
   * not held towards it — held, a new node below everything else drags its
   * whole chain down a little each time one is made.
   */
  fresh?: ReadonlySet<string>;
}

/**
 * Where every node should be.
 *
 * The aim is the one a person tidying the graph by hand would have: wires short,
 * nothing on top of anything else, and as few crossings as is reasonable — while
 * leaving alone whatever the person has placed themselves.
 *
 * - **Columns come from the wiring.** A node is at least one column right of
 *   everything it reads, so the graph reads left to right as a history, and a
 *   node spliced into a chain pushes what comes after it along. A node with
 *   nothing upstream of it — a profile, a parameter — is pulled right to sit
 *   just before the first thing that reads it, instead of being left at the
 *   far left with a long wire.
 * - **Heights come from the wires.** Each node is pulled to where its ports
 *   line up with the ports it is wired to, which is what makes a wire short and
 *   straight. Sorting a column by that pull is the barycentre heuristic, which
 *   is what takes most crossings out.
 * - **Nothing overlaps.** A column is laid out top to bottom with a margin
 *   between nodes, moving each as little as it can from where it wants to be.
 * - **Pinned nodes stay put**, and everything else is laid out around them.
 * - **A rolled-up group is one box.** It is placed like a node, keyed by
 *   `unitOfGroup`; its members are left where they are until it opens again.
 */
export function planLayout(graph: Graph, options: LayoutOptions = {}): Map<string, Position> {
  const model = unitsOf(graph);
  const { order, units } = model;
  const fixed = new Map<string, Position>();
  for (const unit of units.values()) {
    const held = options.hold?.get(unit.id);
    if (held !== undefined) fixed.set(unit.id, held);
    else if (unit.pinned) fixed.set(unit.id, unit.position);
  }
  const height = (id: string): number => units.get(id)!.height;
  const incoming = (id: string): readonly Link[] => model.incoming.get(id) ?? [];
  const outgoing = (id: string): readonly Link[] => model.outgoing.get(id) ?? [];

  // ---- columns: forwards for the earliest each node may be, backwards to pull
  // whatever starts a branch up against the first thing that reads it.
  const x = new Map<string, number>();
  for (const id of order) {
    const pinned = fixed.get(id);
    if (pinned !== undefined) {
      x.set(id, pinned.x);
      continue;
    }
    let earliest = 0;
    for (const link of incoming(id)) {
      earliest = Math.max(earliest, (x.get(link.from) ?? 0) + STEP);
    }
    // Not snapped to the next whole column: after a node pinned a little off
    // the grid, the next one moves only as far as it has to, rather than a
    // whole column — which would drag every node behind it along too.
    x.set(id, earliest);
  }
  for (const id of [...order].reverse()) {
    if (fixed.has(id)) continue;
    const readers = outgoing(id).map((link) => x.get(link.to) ?? 0);
    if (readers.length === 0) continue;
    const latest = Math.floor((Math.min(...readers) - STEP) / STEP + 1e-9) * STEP;
    x.set(id, Math.max(x.get(id)!, latest));
  }

  // ---- heights.
  const y = new Map<string, number>();
  for (const unit of units.values()) y.set(unit.id, fixed.get(unit.id)?.y ?? unit.position.y);

  // Where a node's top wants to be: level with the ports it is wired to.
  const wanted = (id: string): number => {
    const here = y.get(id)!;
    let sum = 0;
    let weight = 0;
    const pull = (other: string): number => (fixed.has(other) ? TO_PINNED : 1);
    for (const link of incoming(id)) {
      const w = pull(link.from);
      sum += w * (y.get(link.from)! + link.fromY - link.toY);
      weight += w;
    }
    for (const link of outgoing(id)) {
      const w = pull(link.to);
      sum += w * (y.get(link.to)! + link.toY - link.fromY);
      weight += w;
    }
    // Nothing to go by at all: stay put.
    return weight === 0 ? here : sum / weight;
  };

  const columnXs = [...new Set([...x.entries()].filter(([id]) => !fixed.has(id)).map(([, value]) => value))].sort(
    (a, b) => a - b,
  );
  const columnOf = (column: number): string[] => {
    // A pinned node is an obstacle in every column it overlaps sideways.
    return [...units.keys()].filter((id) =>
      fixed.has(id) ? Math.abs(x.get(id)! - column) < NODE_WIDTH + COLUMN_GAP / 2 : x.get(id) === column,
    );
  };

  // Wires decide the shape of each connected group, but not where the group
  // as a whole sits — any height would straighten them equally well. That is
  // decided by keeping the group's average height where its members already
  // were, so nothing moves for no reason. Counted per group, not per node: a
  // per-node hold strong enough to keep a group in place would stop a chain
  // lining up, and one weak enough to let it line up lets anything else — a
  // node made far away, a pinned neighbour — drag the whole group after it.
  const groups = groupsOf(model, (id) => !fixed.has(id));
  const recentre = (): void => {
    for (const members of groups) {
      const placed = members.filter((id) => options.fresh?.has(id) !== true);
      if (placed.length === 0) continue;
      let shift = 0;
      for (const id of placed) shift += units.get(id)!.position.y - y.get(id)!;
      shift /= placed.length;
      for (const id of members) y.set(id, y.get(id)! + shift);
    }
  };

  for (let round = 0; round < ROUNDS; round++) {
    recentre();
    const sweep = round % 2 === 0 ? columnXs : [...columnXs].reverse();
    for (const column of sweep) {
      const members = columnOf(column);
      const items = members.map((id) => ({
        id,
        h: height(id),
        want: fixed.has(id) ? fixed.get(id)!.y : wanted(id),
        weight: fixed.has(id) ? FIXED : 1,
      }));
      // Sorting by where each wants to be is the barycentre ordering.
      items.sort((a, b) => a.want + a.h / 2 - (b.want + b.h / 2) || a.id.localeCompare(b.id));
      for (const [id, top] of separate(items)) {
        if (!fixed.has(id)) y.set(id, top);
      }
    }
  }

  const plan = new Map<string, Position>();
  for (const id of units.keys()) {
    const held = fixed.get(id);
    plan.set(id, held ?? { x: x.get(id)!, y: Math.round(y.get(id)!) });
  }
  return plan;
}

// ------------------------------------------------------------------ units

/**
 * One thing the layout places: a node, or a rolled-up group standing in for
 * all of its members. A group's members are not placed while it is rolled up;
 * they keep wherever they were, and the box is placed instead.
 */
interface Unit {
  id: string;
  height: number;
  position: Position;
  pinned: boolean;
}

/** A wire between two units, with where it meets each, from the unit's top. */
interface Link {
  from: string;
  to: string;
  fromY: number;
  toY: number;
}

interface Units {
  /** Upstream before downstream. */
  order: string[];
  units: Map<string, Unit>;
  incoming: Map<string, Link[]>;
  outgoing: Map<string, Link[]>;
}

function unitsOf(graph: Graph): Units {
  const units = new Map<string, Unit>();
  const unitOf = new Map<NodeId, string>();
  const boxes = new Map<string, ReturnType<typeof rollupBox>>();

  for (const group of graph.allGroups()) {
    if (!isRolledUp(graph, group)) continue;
    const box = rollupBox(graph, group);
    const id = unitOfGroup(group.id);
    boxes.set(id, box);
    units.set(id, { id, height: box.height, position: group.position, pinned: group.pinned === true });
    for (const member of group.members) unitOf.set(member, id);
  }
  for (const node of graph.allNodes()) {
    if (unitOf.has(node.id)) continue;
    unitOf.set(node.id, node.id);
    units.set(node.id, {
      id: node.id,
      height: nodeHeight(graph.schemaOf(node.id)),
      position: node.position,
      pinned: node.pinned === true,
    });
  }

  const incoming = new Map<string, Link[]>();
  const outgoing = new Map<string, Link[]>();
  for (const edge of graph.allEdges()) {
    const from = unitOf.get(edge.from.node)!;
    const to = unitOf.get(edge.to.node)!;
    if (from === to) continue;
    const fromBox = boxes.get(from);
    const toBox = boxes.get(to);
    const link: Link = {
      from,
      to,
      fromY:
        fromBox?.outputY(edge.from.node, edge.from.port) ??
        outputPortY(graph.schemaOf(edge.from.node), edge.from.port),
      toY: toBox?.inputY(edge.to.node, edge.to.port) ?? inputPortY(graph.schemaOf(edge.to.node), edge.to.port),
    };
    (outgoing.get(from) ?? outgoing.set(from, []).get(from)!).push(link);
    (incoming.get(to) ?? incoming.set(to, []).get(to)!).push(link);
  }

  // Rolled-up groups are convex, so the units are still in a DAG; ordering
  // them follows the nodes' own order, which keeps ties as they always were.
  const order: string[] = [];
  const placed = new Set<string>();
  const remaining = new Map<string, number>();
  for (const id of units.keys()) remaining.set(id, (incoming.get(id) ?? []).length);
  const ready = graph
    .topologicalOrder()
    .map((nodeId) => unitOf.get(nodeId)!)
    .filter((id, index, all) => all.indexOf(id) === index);
  let progress = true;
  while (order.length < units.size && progress) {
    progress = false;
    for (const id of ready) {
      if (placed.has(id) || remaining.get(id)! > 0) continue;
      placed.add(id);
      order.push(id);
      progress = true;
      for (const link of outgoing.get(id) ?? []) remaining.set(link.to, remaining.get(link.to)! - 1);
    }
  }
  if (order.length !== units.size) throw new Error('Rolled-up groups leave the graph with a cycle');

  return { order, units, incoming, outgoing };
}

/** The units `include` admits, in groups connected by wires among themselves. */
function groupsOf(model: Units, include: (id: string) => boolean): string[][] {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of model.units.keys()) {
    if (seen.has(id) || !include(id)) continue;
    const group: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length > 0) {
      const id = stack.pop()!;
      group.push(id);
      const neighbours = [
        ...(model.incoming.get(id) ?? []).map((link) => link.from),
        ...(model.outgoing.get(id) ?? []).map((link) => link.to),
      ];
      for (const next of neighbours) {
        if (seen.has(next) || !include(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
    groups.push(group);
  }
  return groups;
}

/**
 * Tops for a column of nodes, in the order given, with a margin between each,
 * each as close as it can be to where it wants to be.
 *
 * Overlapping neighbours are merged into a block that moves as one, placed at
 * the weighted mean of where its members want it — the least total movement
 * that leaves them apart. A pinned member's weight dwarfs the rest, so a block
 * holding one stays where that node is.
 */
function separate(
  items: ReadonlyArray<{ id: string; h: number; want: number; weight: number }>,
): Map<string, number> {
  interface Block {
    members: Array<{ id: string; offset: number }>;
    height: number;
    sum: number;
    weight: number;
  }
  const at = (block: Block): number => block.sum / block.weight;

  const blocks: Block[] = [];
  for (const item of items) {
    let block: Block = {
      members: [{ id: item.id, offset: 0 }],
      height: item.h,
      sum: item.weight * item.want,
      weight: item.weight,
    };
    let previous = blocks[blocks.length - 1];
    while (previous !== undefined && at(previous) + previous.height + ROW_GAP > at(block)) {
      blocks.pop();
      const shift = previous.height + ROW_GAP;
      block = {
        members: [...previous.members, ...block.members.map((m) => ({ id: m.id, offset: m.offset + shift }))],
        height: shift + block.height,
        sum: previous.sum + block.sum - shift * block.weight,
        weight: previous.weight + block.weight,
      };
      previous = blocks[blocks.length - 1];
    }
    blocks.push(block);
  }

  const tops = new Map<string, number>();
  for (const block of blocks) {
    for (const member of block.members) tops.set(member.id, at(block) + member.offset);
  }
  return tops;
}
