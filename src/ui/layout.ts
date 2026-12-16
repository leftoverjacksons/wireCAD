import { isAvatarLink } from '../core/avatars.js';
import type { Graph } from '../core/graph.js';
import type { GroupDisplay } from '../core/groups.js';
import { groupDisplay, unitWithin } from '../core/groups.js';
import type { GroupId, NodeId } from '../core/types.js';
import {
  COLUMN_GAP,
  GROUP_HEADER,
  GROUP_PAD,
  NODE_WIDTH,
  ROW_GAP,
  inputPortY,
  nodeHeight,
  outputPortY,
} from './metrics.js';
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
   * A group is held by `unitOfGroup(its id)`.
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
 * Where every node, and every group's box or frame, should be.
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
 * - **A group is one block.** A rolled-up group is a box, placed like a node.
 *   An open group is laid out inside first, then placed in whatever holds it
 *   as one block the size of its frame — which is what keeps everything else
 *   out of its frame. Groups nest, so this goes as deep as they do. Keyed by
 *   `unitOfGroup`; a box's insides are left where they are until it opens.
 */
export function planLayout(graph: Graph, options: LayoutOptions = {}): Map<string, Position> {
  const display = groupDisplay(graph);
  const plan = new Map<string, Position>();
  const root = planLevel(graph, display, undefined, { x: 0, y: 0 }, options);
  place(root, { x: 0, y: 0 }, plan);
  return plan;
}

/** How a level came out: its units' places, relative to its frame's corner. */
interface Level {
  rel: Map<string, Position>;
  width: number;
  height: number;
  /** Where the frame has to be, because something inside it cannot move. */
  fixedAt: Position | null;
  /** Open groups inside, and how they came out. */
  inner: Map<GroupId, Level>;
  /** Port heights within the frame, for wires reaching into it from outside. */
  portY(nodeId: NodeId, port: string, output: boolean): number;
}

function place(level: Level, at: Position, plan: Map<string, Position>): void {
  for (const [unit, rel] of level.rel) {
    const absolute = { x: Math.round(at.x + rel.x), y: Math.round(at.y + rel.y) };
    plan.set(unit, absolute);
    const groupId = unit.startsWith('group:') ? unit.slice('group:'.length) : null;
    const inner = groupId === null ? undefined : level.inner.get(groupId);
    if (inner !== undefined) place(inner, absolute, plan);
  }
}

/**
 * Lays out what one container holds — the top level, or an open group —
 * with the open groups inside it done first, so each is a block of known size.
 * `origin` is where the container's frame is now; positions inside are worked
 * out relative to it.
 */
function planLevel(
  graph: Graph,
  display: ReadonlyMap<GroupId, GroupDisplay>,
  container: GroupId | undefined,
  origin: Position,
  options: LayoutOptions,
): Level {
  const unitOf = new Map<NodeId, string>();
  const groupsHere = new Set<GroupId>();
  for (const node of graph.allNodes()) {
    const unit = unitWithin(graph, display, container, node.id);
    if (unit === null) continue;
    if (unit.kind === 'group') {
      unitOf.set(node.id, unitOfGroup(unit.id));
      groupsHere.add(unit.id);
    } else {
      unitOf.set(node.id, node.id);
    }
  }

  const inner = new Map<GroupId, Level>();
  const boxes = new Map<GroupId, ReturnType<typeof rollupBox>>();
  const units = new Map<string, Unit>();
  const relative = (at: Position): Position => ({ x: at.x - origin.x, y: at.y - origin.y });
  const heldOrPinned = (unit: string, pinned: boolean, at: Position): Position | null => {
    const held = options.hold?.get(unit);
    if (held !== undefined) return relative(held);
    return pinned ? relative(at) : null;
  };

  for (const groupId of groupsHere) {
    const group = graph.requireGroup(groupId);
    const id = unitOfGroup(groupId);
    if (display.get(groupId) === 'box') {
      const box = rollupBox(graph, group);
      boxes.set(groupId, box);
      units.set(id, {
        id,
        width: NODE_WIDTH,
        height: box.height,
        position: relative(group.position),
        fixedAt: heldOrPinned(id, group.pinned === true, group.position),
      });
      continue;
    }
    const level = planLevel(graph, display, groupId, group.position, options);
    inner.set(groupId, level);
    units.set(id, {
      id,
      width: level.width,
      height: level.height,
      position: relative(group.position),
      fixedAt:
        heldOrPinned(id, group.pinned === true, group.position) ??
        (level.fixedAt === null ? null : relative(level.fixedAt)),
    });
  }
  for (const [nodeId, unit] of unitOf) {
    if (unit !== nodeId) continue;
    const node = graph.requireNode(nodeId);
    units.set(nodeId, {
      id: nodeId,
      width: NODE_WIDTH,
      height: nodeHeight(graph.schemaOf(nodeId)),
      position: relative(node.position),
      fixedAt: heldOrPinned(nodeId, node.pinned === true, node.position),
    });
  }

  // Where a port is, from the top of the unit that shows it.
  const portY = (unit: string, nodeId: NodeId, port: string, output: boolean): number => {
    if (unit === nodeId) {
      const schema = graph.schemaOf(nodeId);
      return output ? outputPortY(schema, port) : inputPortY(schema, port);
    }
    const groupId = unit.slice('group:'.length);
    const box = boxes.get(groupId);
    if (box !== undefined) return output ? box.outputY(nodeId, port) : box.inputY(nodeId, port);
    return inner.get(groupId)!.portY(nodeId, port, output);
  };

  const incoming = new Map<string, Link[]>();
  const outgoing = new Map<string, Link[]>();
  for (const edge of graph.allEdges()) {
    // An avatar stands where its value is used: the hidden link back to its
    // parameter must not pull it across the graph to the parameter's side.
    if (isAvatarLink(graph, edge)) continue;
    const from = unitOf.get(edge.from.node);
    const to = unitOf.get(edge.to.node);
    if (from === undefined || to === undefined || from === to) continue;
    const link: Link = {
      from,
      to,
      fromY: portY(from, edge.from.node, edge.from.port, true),
      toY: portY(to, edge.to.node, edge.to.port, false),
    };
    (outgoing.get(from) ?? outgoing.set(from, []).get(from)!).push(link);
    (incoming.get(to) ?? incoming.set(to, []).get(to)!).push(link);
  }

  const order = orderOf(graph, units, unitOf, outgoing, incoming);
  const band = valueBand(graph, units, unitOf);
  let rel: Map<string, Position>;
  if (band.length === 0 || band.length === units.size) {
    rel = arrange(units, order, incoming, outgoing, options.fresh);
  } else {
    // The groups that only hold numbers go in a row along the top, in the
    // order they read each other through avatars, and the parts go under them:
    // the way a person lays out Parameters, Derived and then the parts. Their
    // only links to the rest are avatars, which the arrangement ignores, so
    // left to it they would be stacked down the first column with everything
    // else.
    const inBand = new Set(band);
    const rest = new Map([...units].filter(([id]) => !inBand.has(id)));
    rel = arrange(
      rest,
      order.filter((id) => !inBand.has(id)),
      incoming,
      outgoing,
      options.fresh,
    );
    let left = Infinity;
    let top = Infinity;
    for (const at of rel.values()) {
      left = Math.min(left, at.x);
      top = Math.min(top, at.y);
    }
    const tallest = Math.max(...band.map((id) => units.get(id)!.height));
    let x = left;
    for (const id of band) {
      rel.set(id, { x, y: top - BAND_GAP - tallest });
      x += units.get(id)!.width + COLUMN_GAP;
    }
  }

  const finish = (shift: Position, width: number, height: number, fixedAt: Position | null): Level => {
    const shifted = new Map([...rel].map(([id, at]) => [id, { x: at.x - shift.x, y: at.y - shift.y }]));
    return {
      rel: shifted,
      width,
      height,
      fixedAt,
      inner,
      portY: (nodeId, port, output) => {
        const unit = unitOf.get(nodeId)!;
        return shifted.get(unit)!.y + portY(unit, nodeId, port, output);
      },
    };
  };

  if (container === undefined) return finish({ x: 0, y: 0 }, 0, 0, null);

  // A frame fits what it holds, with room round it and its name on top.
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [id, at] of rel) {
    const unit = units.get(id)!;
    left = Math.min(left, at.x);
    top = Math.min(top, at.y);
    right = Math.max(right, at.x + unit.width);
    bottom = Math.max(bottom, at.y + unit.height);
  }
  const corner = { x: left - GROUP_PAD, y: top - GROUP_PAD - GROUP_HEADER };
  const anyFixed = [...units.values()].some((unit) => unit.fixedAt !== null);
  return finish(
    corner,
    right - left + GROUP_PAD * 2,
    bottom - top + GROUP_PAD * 2 + GROUP_HEADER,
    anyFixed ? { x: origin.x + corner.x, y: origin.y + corner.y } : null,
  );
}

/** Between the row of number groups and the parts under it. */
const BAND_GAP = ROW_GAP * 3;

/**
 * The groups at this level that only hold numbers — parameters, expressions
 * and their avatars — and are joined to everything else only by avatar links,
 * ordered so a group comes after the groups it reads. A group placed by hand
 * keeps its place and is left out.
 */
function valueBand(graph: Graph, units: ReadonlyMap<string, Unit>, unitOf: ReadonlyMap<NodeId, string>): string[] {
  const band = new Set<string>();
  for (const unit of units.values()) {
    if (!unit.id.startsWith('group:') || unit.fixedAt !== null) continue;
    const members = graph.nodesIn(unit.id.slice('group:'.length));
    if (members.length === 0 || !members.every((id) => graph.requireNode(id).type.startsWith('math.'))) continue;
    const inside = new Set(members);
    const joined = graph
      .allEdges()
      .some((edge) => inside.has(edge.from.node) !== inside.has(edge.to.node) && !isAvatarLink(graph, edge));
    if (!joined) band.add(unit.id);
  }
  // What reads what through avatars, between groups in the row.
  const reads = new Map<string, Set<string>>();
  for (const edge of graph.allEdges()) {
    if (!isAvatarLink(graph, edge)) continue;
    const from = unitOf.get(edge.from.node);
    const to = unitOf.get(edge.to.node);
    if (from === undefined || to === undefined || from === to || !band.has(from) || !band.has(to)) continue;
    (reads.get(to) ?? reads.set(to, new Set()).get(to)!).add(from);
  }
  // In the document's order where nothing decides, so the row is stable.
  const first = new Map<string, number>();
  graph.allNodes().forEach((node, index) => {
    const unit = unitOf.get(node.id);
    if (unit !== undefined && band.has(unit) && !first.has(unit)) first.set(unit, index);
  });
  const waiting = [...band].sort((a, b) => first.get(a)! - first.get(b)!);
  const ordered: string[] = [];
  while (waiting.length > 0) {
    const index = waiting.findIndex((id) => [...(reads.get(id) ?? [])].every((other) => ordered.includes(other)));
    // A loop between groups is let loose by groupDisplay; take the next anyway.
    ordered.push(...waiting.splice(index < 0 ? 0 : index, 1));
  }
  return ordered;
}

/** One thing a level places: a node, a rolled-up box, or an open group's frame. */
interface Unit {
  id: string;
  width: number;
  height: number;
  /** Where it is now, relative to the level. */
  position: Position;
  /** Where it has to stay, relative to the level, if it cannot move. */
  fixedAt: Position | null;
}

/** A wire between two units, with where it meets each, from the unit's top. */
interface Link {
  from: string;
  to: string;
  fromY: number;
  toY: number;
}

/**
 * Upstream before downstream. Groups are convex and loops between them are
 * let loose by `groupDisplay`, so the units are still a DAG; following the
 * nodes' own order keeps ties as they always were.
 */
function orderOf(
  graph: Graph,
  units: ReadonlyMap<string, Unit>,
  unitOf: ReadonlyMap<NodeId, string>,
  outgoing: ReadonlyMap<string, Link[]>,
  incoming: ReadonlyMap<string, Link[]>,
): string[] {
  const order: string[] = [];
  const placed = new Set<string>();
  const remaining = new Map<string, number>();
  for (const id of units.keys()) remaining.set(id, (incoming.get(id) ?? []).length);
  const ready = graph
    .topologicalOrder()
    .map((nodeId) => unitOf.get(nodeId))
    .filter((id): id is string => id !== undefined)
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
  if (order.length !== units.size) throw new Error('Groups leave the graph with a loop between them');
  return order;
}

/** Places one level's units, relative to the level. */
function arrange(
  units: ReadonlyMap<string, Unit>,
  order: readonly string[],
  incomingLinks: ReadonlyMap<string, Link[]>,
  outgoingLinks: ReadonlyMap<string, Link[]>,
  freshUnits: ReadonlySet<string> | undefined,
): Map<string, Position> {
  const fixed = new Map<string, Position>();
  for (const unit of units.values()) if (unit.fixedAt !== null) fixed.set(unit.id, unit.fixedAt);
  const width = (id: string): number => units.get(id)!.width;
  const height = (id: string): number => units.get(id)!.height;
  const incoming = (id: string): readonly Link[] => incomingLinks.get(id) ?? [];
  const outgoing = (id: string): readonly Link[] => outgoingLinks.get(id) ?? [];

  // ---- columns: forwards for the earliest each unit may be, backwards to pull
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
      earliest = Math.max(earliest, (x.get(link.from) ?? 0) + width(link.from) + COLUMN_GAP);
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
    const latest = Math.floor((Math.min(...readers) - width(id) - COLUMN_GAP) / STEP + 1e-9) * STEP;
    x.set(id, Math.max(x.get(id)!, latest));
  }

  // ---- heights.
  const y = new Map<string, number>();
  for (const unit of units.values()) y.set(unit.id, fixed.get(unit.id)?.y ?? unit.position.y);

  // Where a unit's top wants to be: level with the ports it is wired to.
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
  const startingAt = (column: number): string[] =>
    [...units.keys()].filter((id) => !fixed.has(id) && x.get(id) === column);
  // Anything else that reaches sideways into a column: a pinned node, or a
  // group's frame that starts further left and is wide enough to get here.
  const crossing = (column: number, members: readonly string[]): string[] => {
    const reach = Math.max(NODE_WIDTH, ...members.map(width));
    return [...units.keys()].filter(
      (id) =>
        !members.includes(id) &&
        x.get(id)! < column + reach + COLUMN_GAP / 2 &&
        x.get(id)! + width(id) + COLUMN_GAP / 2 > column,
    );
  };

  // Wires decide the shape of each connected group, but not where the group
  // as a whole sits — any height would straighten them equally well. That is
  // decided by keeping the group's average height where its members already
  // were, so nothing moves for no reason. Counted per group, not per node: a
  // per-node hold strong enough to keep a group in place would stop a chain
  // lining up, and one weak enough to let it line up lets anything else — a
  // node made far away, a pinned neighbour — drag the whole group after it.
  const groups = groupsOf(units, incomingLinks, outgoingLinks, (id) => !fixed.has(id));
  const recentre = (): void => {
    for (const members of groups) {
      const placed = members.filter((id) => freshUnits?.has(id) !== true);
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
      const members = startingAt(column);
      const others = crossing(column, members);
      const items = [
        ...members.map((id) => ({ id, h: height(id), want: wanted(id), weight: 1 })),
        ...others.map((id) => ({ id, h: height(id), want: y.get(id)!, weight: FIXED })),
      ];
      // Sorting by where each wants to be is the barycentre ordering.
      items.sort((a, b) => a.want + a.h / 2 - (b.want + b.h / 2) || a.id.localeCompare(b.id));
      for (const [id, top] of separate(items)) {
        if (members.includes(id)) y.set(id, top);
      }
    }
  }

  // ---- a last pass that guarantees nothing overlaps. Relaxing balances pulls
  // and can leave a unit just touching a frame that reaches into its column
  // from the left; going left to right, each column is fitted round what is
  // already settled, never the other way about.
  for (const column of columnXs) {
    const members = startingAt(column).sort((a, b) => y.get(a)! - y.get(b)!);
    const walls = crossing(column, members)
      .filter((id) => fixed.has(id) || x.get(id)! < column)
      .map((id) => ({ top: y.get(id)!, bottom: y.get(id)! + height(id) }));
    let cursor = -Infinity;
    for (const id of members) {
      const h = height(id);
      let top = Math.max(y.get(id)!, cursor);
      for (let guard = 0; guard < walls.length + 1; guard++) {
        const hit = walls.find((wall) => top < wall.bottom + ROW_GAP && top + h + ROW_GAP > wall.top);
        if (hit === undefined) break;
        // Above the wall if it fits there and that is the nearer, else below.
        const above = hit.top - ROW_GAP - h;
        const below = hit.bottom + ROW_GAP;
        top = above >= cursor && Math.abs(above - y.get(id)!) < Math.abs(below - y.get(id)!) ? above : below;
      }
      y.set(id, top);
      cursor = top + h + ROW_GAP;
    }
  }

  const plan = new Map<string, Position>();
  for (const id of units.keys()) {
    plan.set(id, fixed.get(id) ?? { x: x.get(id)!, y: Math.round(y.get(id)!) });
  }
  return plan;
}

/** The units `include` admits, in groups connected by wires among themselves. */
function groupsOf(
  units: ReadonlyMap<string, Unit>,
  incoming: ReadonlyMap<string, Link[]>,
  outgoing: ReadonlyMap<string, Link[]>,
  include: (id: string) => boolean,
): string[][] {
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const id of units.keys()) {
    if (seen.has(id) || !include(id)) continue;
    const group: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length > 0) {
      const current = stack.pop()!;
      group.push(current);
      const neighbours = [
        ...(incoming.get(current) ?? []).map((link) => link.from),
        ...(outgoing.get(current) ?? []).map((link) => link.to),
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
function separate(items: ReadonlyArray<{ id: string; h: number; want: number; weight: number }>): Map<string, number> {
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
