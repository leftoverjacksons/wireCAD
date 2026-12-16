import type { Graph } from '../core/graph.js';
import { planLayout } from './layout.js';
import { groupOfUnit, unitOfGroup } from './rollup.js';

type Position = { x: number; y: number };

/**
 * How much of the way to its target a node covers each frame. At sixty
 * frames a second that settles in about a third of a second: quick enough to
 * keep up with the work, slow enough to see where things went.
 */
const GLIDE = 0.2;
/** Closer than this, in graph pixels, a node is where it is going. */
const ARRIVED = 0.5;

/**
 * Keeps the graph laid out, and moves it there gently.
 *
 * Whenever the wiring changes, the layout is worked out again and every node
 * glides to its new place, then the graph rests: alive when something changes,
 * still while you work. A document that is opened — or put back by undo —
 * simply appears laid out, because there is nothing to watch move.
 *
 * A node being dragged is held where the pointer has it, and the rest make
 * room for it as it goes; dropped, it is pinned there.
 */
export class LiveLayout {
  /** Keyed by node id, or by `unitOfGroup` for a rolled-up group's box. */
  private targets = new Map<string, Position>();
  /** Nodes the layout has placed at least once; any other is new. */
  private known = new Set<string>();
  private held = new Map<string, Position>();
  private frame: number | null = null;
  /**
   * Whose frames the glide runs on: the node editor's window. A window that is
   * hidden or minimised gives no frames, so the glide follows the editor when
   * it is taken into a window of its own, and back.
   */
  private clock: Window = window;
  private planned = false;
  /** Set while this class moves nodes, so its own moves are not changes to react to. */
  private moving = false;

  constructor(private readonly graph: Graph) {
    graph.subscribe((change) => {
      if (this.moving) return;
      switch (change.kind) {
        case 'node-moved':
        case 'group-moved':
        case 'node-renamed':
        case 'node-visibility':
        case 'node-suppressed':
        case 'node-appearance':
          return;
        case 'input-changed':
          // A value changes no wiring, and planning again anyway is not free:
          // the plan starts from where nodes are, so a second answer for the
          // same wiring can differ, and a slider dragged across a large graph
          // shifted whole blocks of it. Only a change that gives the node other
          // ports (a formula, a choice that grows one) can move anything.
          if (this.portsOf(change.nodeId) !== this.ports.get(change.nodeId)) this.schedule();
          return;
        case 'document-replaced':
          // A document's nodes arrive already somewhere: none of them is new.
          this.known = new Set(this.everyUnit());
          this.replan(true);
          return;
        default:
          // A feature is built from several changes in a row — a node, then its
          // wires. Planning once, after the last of them, lays out the feature
          // rather than each half-built step of it.
          this.schedule();
      }
    });
  }

  /** Where a node or box is going, or where it is if it is not going anywhere. */
  targetOf(unit: string): Position | null {
    return this.targets.get(unit) ?? this.positionOf(unit) ?? null;
  }

  /**
   * A node or a rolled-up group (`unitOfGroup`) the pointer is dragging: hold
   * it there, and lay the rest out around it.
   */
  hold(unit: string, at: Position): void {
    this.held.set(unit, at);
    this.replan(false);
  }

  /** The drag is over. */
  release(unit: string): void {
    this.held.delete(unit);
    this.replan(false);
  }

  /** Where a unit is now: a node's position, or a group box's. */
  private positionOf(unit: string): Position | undefined {
    const groupId = groupOfUnit(unit);
    if (groupId !== null) return this.graph.getGroup(groupId)?.position;
    return this.graph.getNode(unit)?.position;
  }

  private place(unit: string, at: Position): void {
    const groupId = groupOfUnit(unit);
    if (groupId !== null) this.graph.setGroupPosition(groupId, at);
    else this.graph.setPosition(unit, at);
  }

  private everyUnit(): string[] {
    return [...this.graph.allNodes().map((node) => node.id), ...this.graph.allGroups().map((g) => unitOfGroup(g.id))];
  }

  /** Lays the graph out now, without the glide: for a document that has just appeared. */
  settle(): void {
    this.known = new Set(this.everyUnit());
    this.replan(true);
  }

  /** Runs the glide on another window's frames from now on. */
  setClock(clock: Window): void {
    if (clock === this.clock) return;
    const pending = this.frame !== null;
    // A frame asked of a window that has closed never comes, and a glide
    // waiting on it would never move again.
    if (this.frame !== null && !this.clock.closed) this.clock.cancelAnimationFrame(this.frame);
    this.frame = null;
    this.clock = clock;
    if (pending) this.frame = clock.requestAnimationFrame(() => this.step());
  }

  private schedule(): void {
    if (this.planned) return;
    this.planned = true;
    queueMicrotask(() => {
      this.planned = false;
      this.replan(false);
    });
  }

  /** Each node's ports as they were at the last plan. */
  private ports = new Map<string, string>();

  private portsOf(nodeId: string): string | undefined {
    if (this.graph.getNode(nodeId) === undefined) return undefined;
    const schema = this.graph.schemaOf(nodeId);
    return [...schema.inputs.map((port) => port.id), '|', ...schema.outputs.map((port) => port.id)].join(' ');
  }

  private replan(instant: boolean): void {
    this.ports = new Map(this.graph.allNodes().map((node) => [node.id, this.portsOf(node.id) ?? '']));
    const fresh = new Set(this.everyUnit().filter((id) => !this.known.has(id)));
    this.targets = planLayout(this.graph, { hold: this.held, fresh });
    this.known = new Set(this.targets.keys());
    if (instant) {
      this.moving = true;
      try {
        for (const [unit, at] of this.targets) {
          if (!this.held.has(unit)) this.place(unit, at);
        }
      } finally {
        this.moving = false;
      }
      return;
    }
    if (this.frame === null) this.frame = this.clock.requestAnimationFrame(() => this.step());
  }

  private step(): void {
    this.frame = null;
    let travelling = false;

    this.moving = true;
    try {
      for (const [unit, target] of this.targets) {
        if (this.held.has(unit)) continue;
        const position = this.positionOf(unit);
        if (position === undefined) continue;

        const dx = target.x - position.x;
        const dy = target.y - position.y;
        if (dx === 0 && dy === 0) continue;
        if (Math.abs(dx) < ARRIVED && Math.abs(dy) < ARRIVED) {
          this.place(unit, target);
          continue;
        }
        travelling = true;
        this.place(unit, { x: position.x + dx * GLIDE, y: position.y + dy * GLIDE });
      }
    } finally {
      this.moving = false;
    }

    if (travelling) this.frame = this.clock.requestAnimationFrame(() => this.step());
  }
}
