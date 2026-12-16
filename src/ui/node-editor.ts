import { heldBack } from '../core/suppression.js';
import { visibilityFor } from '../core/display.js';
import type { NodeStatus } from '../core/evaluator.js';
import type { Graph, GraphChange } from '../core/graph.js';
import type { GroupDisplay } from '../core/groups.js';
import {
  betweenNode,
  defaultGroupName,
  expandGroup,
  groupDisplay,
  groupName,
  makeGroup,
  planGroup,
  rolledUpGroupOf,
  unitWithin,
} from '../core/groups.js';
import { branchOf, removeAndHeal } from '../core/rewire.js';
import { piecesOf } from '../core/pieces.js';
import { feedersOf, isExpression, parametersByName, renameNode, setFormula, valueOf } from '../core/formulas.js';
import {
  avatarName,
  avatarReading,
  avatarRoot,
  avatarSource,
  avatarsOf,
  isAvatar,
  isAvatarLink,
  makeAvatar,
} from '../core/avatars.js';
import { describeList, expandList, expandedList, foldList, foldRefusal, foldableList } from '../core/lists.js';
import type { Edge, EdgeId, GroupId, NodeId, NodeSchema, PortRef, Value, PortId } from '../core/types.js';
import { isPlane } from '../core/types.js';
import type { NodeReport } from '../worker/protocol.js';
import { nodeKind } from './kind.js';
import { addMenu } from './add-menu.js';
import { showMenu } from './menu.js';
import type { GroupMenuAction, NodeMenuAction } from './node-menu.js';
import { drawsPlane, groupMenu, nodeMenu } from './node-menu.js';
import type { RollupBox } from './rollup.js';
import { rollupBox, unitOfGroup } from './rollup.js';
import {
  GROUP_HEADER,
  GROUP_PAD,
  HEADER_HEIGHT,
  NODE_WIDTH,
  ROW_HEIGHT,
  inputPortY,
  nodeHeight,
  outputPortY,
  portCentreY,
  portLayout,
} from './metrics.js';

export interface NodeEditorCallbacks {
  /** Called immediately before a mutation, so history can snapshot the old state. */
  onBeforeChange(): void;
  /** A node is being dragged by hand, and is here now. */
  onNodeDragged?(nodeId: NodeId, at: { x: number; y: number }): void;
  /** A drag is over; `moved` is false for a press that never went anywhere. */
  onNodeDropped?(nodeId: NodeId, moved: boolean): void;
  /** A rolled-up group's box is being dragged by hand, and is here now. */
  onGroupDragged?(groupId: GroupId, at: { x: number; y: number }): void;
  onGroupDropped?(groupId: GroupId, moved: boolean): void;
  /**
   * Where a node is on its way to, when the layout is moving it. A rolled-up
   * group is asked about by `unitOfGroup(its id)`.
   */
  targetOf?(unit: string): { x: number; y: number } | null;
  onDocumentChanged(): void;
  onSelectionChanged(nodeId: NodeId | null): void;
  /**
   * Whether this node can be reopened, and doing so.
   *
   * What editing a feature means belongs to whoever owns the dialogs, not to
   * the graph view: today a sketch reopens its drawing session, and a feature
   * dialog that can load its own node will arrive behind the same two calls.
   */
  canEdit(nodeId: NodeId): boolean;
  onEdit(nodeId: NodeId): void;
  /**
   * Look at the model as it was at this node, or stop looking back.
   *
   * Which point the view is at belongs to whoever owns the viewport: the graph
   * view only says which node was asked for.
   */
  onRollBack(nodeId: NodeId | null): void;
  /** Writes out every body the node makes, in the format named. */
  onExport(nodeId: NodeId, format: 'stl' | 'step'): void;
}

interface NodeView {
  element: HTMLElement;
  /** On an avatar, where its source's value is shown. */
  readout?: HTMLElement;
  schema: NodeSchema;
  statusEl: HTMLElement;
  /** Every literal input drawn on the node, so a value set elsewhere is mirrored here. */
  fields: Map<string, HTMLInputElement | HTMLSelectElement>;
  eye: HTMLElement | null;
  /** The ports this view was drawn for, to notice when a node grows another. */
  ports: string;
}

type Drag =
  | { kind: 'pan'; pointerId: number; startX: number; startY: number; panX: number; panY: number }
  | {
      kind: 'node';
      pointerId: number;
      nodeId: NodeId;
      offsetX: number;
      offsetY: number;
      captured: boolean;
    }
  | {
      kind: 'group';
      pointerId: number;
      groupId: GroupId;
      offsetX: number;
      offsetY: number;
      captured: boolean;
    }
  | {
      kind: 'marquee';
      pointerId: number;
      startX: number;
      startY: number;
      before: ReadonlySet<NodeId>;
      element: HTMLElement;
    }
  | { kind: 'wire'; pointerId: number; origin: PortRef; fromOutput: boolean };

interface BoxView {
  element: HTMLElement;
  box: RollupBox;
  statusEl: HTMLElement;
}

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2.5;

/** What an unwired, non-numeric input is currently holding. */
function describeLiteral(value: Value): string {
  if (value === null) return 'unconnected';
  if (Array.isArray(value)) return `${value.length} values`;
  if (isPlane(value)) return 'plane';
  if (typeof value === 'object') return 'geometry';
  return String(value);
}

function wirePath(x1: number, y1: number, x2: number, y2: number): string {
  const reach = Math.max(60, Math.abs(x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + reach} ${y1}, ${x2 - reach} ${y2}, ${x2} ${y2}`;
}

export class NodeEditor {
  private readonly canvas: HTMLElement;
  private readonly wireLayer: SVGSVGElement;
  private readonly hud: HTMLElement;
  /** When the message in the corner gives way to the zoom readout again. */
  private hudReset: number | undefined;

  private readonly views = new Map<NodeId, NodeView>();
  /** Rolled-up groups, drawn as one box each. */
  private readonly boxes = new Map<GroupId, BoxView>();
  /** Open groups, drawn as a shaded frame round what they hold. */
  private readonly frames = new Map<GroupId, HTMLElement>();
  /** How each group is drawn, worked out once per rebuild. */
  private display: ReadonlyMap<GroupId, GroupDisplay> = new Map();
  private readonly wires = new Map<EdgeId, { visible: SVGPathElement; hit: SVGPathElement }>();

  private ghost: SVGPathElement | null = null;
  /** Takes the open menu away again, if one is open. */
  private closeMenu: () => void = () => undefined;
  private drag: Drag | null = null;
  private selected: NodeId | null = null;
  /**
   * Nodes picked together, for grouping. The selection is the one node the
   * rest of the program is told about; picking more alongside it with Shift
   * is the graph view's own business.
   */
  private picked = new Set<NodeId>();
  private selectedGroup: GroupId | null = null;

  private pan = { x: 60, y: 40 };
  private zoom = 1;

  private shownNodes = new Set<NodeId>();
  /** The point the view is rolled back to, and what that treats as absent. */
  private marker: NodeId | null = null;
  private beyond = new Set<NodeId>();

  constructor(
    private readonly container: HTMLElement,
    private readonly graph: Graph,
    private readonly callbacks: NodeEditorCallbacks,
  ) {
    this.container.classList.add('editor');
    this.container.tabIndex = 0;

    this.canvas = document.createElement('div');
    this.canvas.className = 'editor-canvas';

    this.wireLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.wireLayer.setAttribute('class', 'editor-wires');
    this.wireLayer.setAttribute('viewBox', '-10000 -10000 20000 20000');
    this.wireLayer.setAttribute('width', '20000');
    this.wireLayer.setAttribute('height', '20000');
    this.wireLayer.style.left = '-10000px';
    this.wireLayer.style.top = '-10000px';

    this.canvas.append(this.wireLayer);
    this.container.append(this.canvas);

    this.hud = document.createElement('div');
    this.hud.className = 'editor-hud';
    this.container.append(this.hud);

    this.container.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.container.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.container.addEventListener('pointerup', (event) => this.onPointerUp(event));
    this.container.addEventListener('pointercancel', () => this.endDrag());
    this.container.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.container.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.container.addEventListener('contextmenu', (event) => this.onContextMenu(event));

    graph.subscribe((change) => this.onGraphChange(change));

    this.rebuild();
    this.applyTransform();
  }

  /** Every port a node currently has, as one string to compare against. */
  private portSignature(nodeId: NodeId): string {
    const schema = this.graph.schemaOf(nodeId);
    return [...schema.inputs, ...schema.outputs].map((port) => port.id).join(',');
  }

  private onGraphChange(change: GraphChange): void {
    switch (change.kind) {
      case 'node-moved': {
        this.positionNode(change.nodeId);
        this.redrawWiresFor(change.nodeId);
        if (this.graph.groupOf(change.nodeId) !== undefined) this.positionFrames();
        break;
      }
      case 'group-moved': {
        this.positionBox(change.groupId);
        if (this.graph.getGroup(change.groupId) !== undefined) {
          for (const member of this.graph.nodesIn(change.groupId)) this.redrawWiresFor(member);
        }
        this.positionFrames();
        break;
      }
      case 'input-changed': {
        // An expression's avatar reads what the expression works out, which
        // any value upstream of it can change, not only its own source's.
        for (const [id, view] of this.views) {
          if (view.readout !== undefined) view.readout.textContent = avatarReading(this.graph, id, valueOf);
        }
        // A node whose ports depend on its own inputs may have just grown one
        // or lost one — a sketch dimension added or removed. Only then is the
        // node rebuilt, because rebuilding on every value would take the field
        // being typed in with it.
        const view = this.views.get(change.nodeId);
        if (view !== undefined && view.ports !== this.portSignature(change.nodeId)) {
          this.rebuild();
          break;
        }

        // Mirror the new value, but never fight the field the user is typing in.
        const field = view?.fields.get(change.portId);
        if (field !== undefined && this.container.ownerDocument.activeElement !== field) {
          const value = this.graph.inputValue(change.nodeId, change.portId);
          field.value = String(value ?? (field.tagName === 'SELECT' ? '' : 0));
        }
        break;
      }
      case 'node-appearance': {
        // Only the dot: a colour picker sends a change for every step of a
        // drag, and rebuilding the editor for each would take it down under it.
        const view = this.views.get(change.nodeId);
        if (view === undefined) this.rebuild();
        else this.paintColourDot(view.element, change.nodeId);
        break;
      }
      default:
        this.rebuild();
    }
  }

  /**
   * A dot in the header of the node a body was born at, in the body's colour,
   * so where a colour is kept can be seen from the graph.
   */
  private paintColourDot(element: HTMLElement, nodeId: NodeId): void {
    const header = element.querySelector<HTMLElement>('.node-header');
    if (header === null) return;
    let dot = header.querySelector<HTMLElement>('.node-colour');
    const colour = this.graph.getNode(nodeId)?.appearance?.colour;
    if (colour === undefined) {
      dot?.remove();
      return;
    }
    if (dot === null) {
      dot = element.ownerDocument.createElement('span');
      dot.className = 'node-colour';
      dot.title = 'The colour of the body made here';
      header.prepend(dot);
    }
    dot.style.background = colour;
  }

  /**
   * An expression's formula, edited in place. It is written to the graph on
   * Enter or when the field is left, not per keystroke: each name typed grows
   * a port and may link a parameter, and half a name should do neither. Tab
   * completes the word being typed to a parameter's name.
   */
  private formulaField(nodeId: NodeId): HTMLInputElement {
    const field = this.container.ownerDocument.createElement('input');
    field.type = 'text';
    field.className = 'port-value port-formula';
    field.spellcheck = false;
    field.placeholder = 'width + 2*clearance';
    const formula = String(this.graph.inputValue(nodeId, 'formula') ?? '');
    field.value = formula;
    field.title = formula;
    field.addEventListener('pointerdown', (event) => event.stopPropagation());
    field.addEventListener('focus', () => {
      const names = [...parametersByName(this.graph).keys()];
      field.title =
        names.length === 0
          ? 'Nothing named yet: name a Number or an Expression to read it here'
          : `Names: ${names.join(', ')}`;
    });

    const commit = (): void => {
      const next = field.value.trim();
      if (next === String(this.graph.inputValue(nodeId, 'formula') ?? '')) return;
      this.callbacks.onBeforeChange();
      setFormula(this.graph, nodeId, next);
      this.callbacks.onDocumentChanged();
    };
    field.addEventListener('blur', commit);
    field.addEventListener('keydown', (event) => {
      // Keep typing away from the editor's own shortcuts.
      event.stopPropagation();
      if (event.key === 'Enter') field.blur();
      else if (event.key === 'Escape') {
        field.value = String(this.graph.inputValue(nodeId, 'formula') ?? '');
        field.blur();
      } else if (event.key === 'Tab') {
        const end = field.selectionStart ?? field.value.length;
        const word = /[A-Za-z_][A-Za-z0-9_]*$/.exec(field.value.slice(0, end))?.[0];
        if (word === undefined) return;
        const match = [...parametersByName(this.graph).keys()].find((name) => name.startsWith(word) && name !== word);
        if (match === undefined) return;
        event.preventDefault();
        field.value = field.value.slice(0, end - word.length) + match + field.value.slice(end);
        const at = end - word.length + match.length;
        field.setSelectionRange(at, at);
      }
    });
    return field;
  }

  /** Rename in place. Clearing the field puts the type's own name back. */
  private beginRename(nodeId: NodeId): void {
    const view = this.views.get(nodeId);
    const title = view?.element.querySelector<HTMLElement>('.node-title');
    if (view === undefined || title === null || title === undefined) return;

    const field = this.container.ownerDocument.createElement('input');
    field.type = 'text';
    field.className = 'node-rename';
    field.value = this.graph.requireNode(nodeId).label ?? '';
    field.placeholder = view.schema.label;
    field.addEventListener('pointerdown', (event) => event.stopPropagation());
    field.addEventListener('dblclick', (event) => event.stopPropagation());

    let settled = false;
    const finish = (commit: boolean): void => {
      if (settled) return;
      settled = true;
      if (!commit) {
        field.replaceWith(title);
        return;
      }
      this.callbacks.onBeforeChange();
      // Renaming rebuilds the view, which is what removes the field. A
      // parameter's new name is carried into the formulas that read it.
      const refused = renameNode(this.graph, nodeId, field.value);
      if (refused !== null) {
        field.replaceWith(title);
        this.notify(refused, true);
        return;
      }
      this.callbacks.onDocumentChanged();
    };

    field.addEventListener('blur', () => finish(true));
    field.addEventListener('keydown', (event) => {
      // Keep typing away from the editor's own shortcuts.
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      else if (event.key === 'Escape') finish(false);
    });

    title.replaceWith(field);
    field.focus();
    field.select();
  }

  // --------------------------------------------------------------------- menu

  /**
   * The menu a right-click on a node opens.
   *
   * Everything in it is something the graph can already do; what the menu adds
   * is saying what each one will cost before it is done. Deleting a fillet from
   * the middle of a chain and deleting the extrude the whole chain hangs on are
   * the same gesture on two nodes, and only the menu can tell them apart.
   */
  private onContextMenu(event: MouseEvent): void {
    const groupEl = (event.target as HTMLElement).closest<HTMLElement>('[data-group-id]');
    const groupId = groupEl?.dataset.groupId;
    if (groupId !== undefined && this.graph.getGroup(groupId) !== undefined) {
      event.preventDefault();
      this.container.focus();
      this.selectGroup(groupId);
      this.openGroupMenu(groupId, event.clientX, event.clientY);
      return;
    }

    const nodeEl = (event.target as HTMLElement).closest<HTMLElement>('.node');
    const nodeId = nodeEl?.dataset.nodeId;
    if (nodeId === undefined || this.graph.getNode(nodeId) === undefined) {
      // The empty background is where new nodes come from.
      event.preventDefault();
      this.container.focus();
      this.openAddMenu(event);
      return;
    }

    event.preventDefault();
    this.container.focus();
    // A right-click on one of the picked nodes is about all of them; anywhere
    // else it starts over from this one.
    if (this.picked.has(nodeId)) this.setPrimary(nodeId);
    else this.select(nodeId);
    this.openMenu(nodeId, event.clientX, event.clientY);
  }

  private openAddMenu(event: MouseEvent): void {
    const at = this.toGraphPoint(event);
    this.closeMenu();
    this.closeMenu = showMenu(this.container, {
      title: 'Add node',
      items: addMenu(),
      clientX: event.clientX,
      clientY: event.clientY,
      onChoose: (type) => this.addNodeAt(type, at),
    });
  }

  /**
   * Puts a node where the menu was opened, and pinned there: the place was
   * chosen, as surely as one dragged to. A Number opens straight into its name,
   * since naming it is what makes it a parameter.
   */
  addNodeAt(type: string, at: { x: number; y: number }): NodeId {
    this.closeMenu();
    this.callbacks.onBeforeChange();
    const node = this.graph.addNode(type, { position: at, pinned: true });
    this.callbacks.onDocumentChanged();
    this.select(node.id);
    if (type === 'math.number') this.beginRename(node.id);
    if (type === 'math.expression') this.views.get(node.id)?.fields.get('formula')?.focus();
    return node.id;
  }

  private openGroupMenu(groupId: GroupId, clientX: number, clientY: number): void {
    const group = this.graph.requireGroup(groupId);
    this.closeMenu();
    this.closeMenu = showMenu(this.container, {
      title: groupName(this.graph, group),
      items: groupMenu(this.graph, groupId),
      clientX,
      clientY,
      onChoose: (action) => this.runGroupAction(groupId, action as GroupMenuAction),
    });
  }

  runGroupAction(groupId: GroupId, action: GroupMenuAction): void {
    this.closeMenu();
    if (this.graph.getGroup(groupId) === undefined) return;
    switch (action) {
      case 'expand':
        this.setRolledUp(groupId, false);
        return;
      case 'roll-up':
        this.setRolledUp(groupId, true);
        return;
      case 'rename-group':
        this.beginGroupRename(groupId);
        return;
      case 'unpin-group':
        this.callbacks.onBeforeChange();
        this.graph.setGroupPinned(groupId, false);
        return;
      case 'ungroup':
        this.callbacks.onBeforeChange();
        if (this.selectedGroup === groupId) this.selectedGroup = null;
        this.graph.removeGroup(groupId);
        return;
    }
  }

  private openMenu(nodeId: NodeId, clientX: number, clientY: number): void {
    this.closeMenu();
    this.closeMenu = showMenu(this.container, {
      title: this.graph.getNode(nodeId)?.label ?? this.graph.schemaOf(nodeId).label,
      items: nodeMenu(this.graph, nodeId, {
        editable: this.callbacks.canEdit(nodeId),
        shown: this.shownNodes.has(nodeId),
        rolledBackTo: this.marker,
        picked: [...this.picked],
      }),
      clientX,
      clientY,
      onChoose: (action) => this.runMenuAction(nodeId, action as NodeMenuAction),
    });
  }

  /**
   * Does what a menu entry says, wherever the menu was opened.
   *
   * The viewport's menu offers the same things for the body under the cursor as
   * this one does for the node that made it, so there is one implementation and
   * two ways in.
   */
  runMenuAction(nodeId: NodeId, action: NodeMenuAction): void {
    this.closeMenu();
    if (this.graph.getNode(nodeId) === undefined) return;

    switch (action) {
      case 'edit':
        this.callbacks.onEdit(nodeId);
        return;
      case 'roll-back':
        this.callbacks.onRollBack(nodeId);
        return;
      case 'return':
        this.callbacks.onRollBack(null);
        return;
      case 'rename': {
        // A node inside a rolled-up box has no title on screen to type into.
        // Every box it is inside opens, outermost first.
        for (let hiding = this.boxOf(nodeId); hiding !== undefined; hiding = this.boxOf(nodeId)) {
          this.setRolledUp(hiding, false);
          this.rebuild();
        }
        this.reveal(nodeId);
        this.beginRename(nodeId);
        return;
      }
      case 'avatar': {
        // Beside the node it was made from, to be dragged where it is wanted.
        const from = this.graph.requireNode(nodeId).position;
        this.callbacks.onBeforeChange();
        const made = makeAvatar(this.graph, nodeId, { x: from.x + NODE_WIDTH + 40, y: from.y });
        this.callbacks.onDocumentChanged();
        this.select(made);
        this.reveal(made);
        return;
      }
      case 'go-to-source':
        this.goToSource(nodeId);
        return;
      case 'hide':
      case 'show':
        this.callbacks.onBeforeChange();
        this.graph.setVisibility(nodeId, visibilityFor(this.graph, nodeId, action === 'show', this.marker));
        this.callbacks.onDocumentChanged();
        return;
      case 'auto':
        this.callbacks.onBeforeChange();
        this.graph.setVisibility(nodeId, undefined);
        this.callbacks.onDocumentChanged();
        return;
      case 'suppress':
      case 'unsuppress':
        this.callbacks.onBeforeChange();
        this.graph.setSuppressed(nodeId, action === 'suppress');
        this.callbacks.onDocumentChanged();
        return;
      case 'unpin':
        this.callbacks.onBeforeChange();
        this.graph.setPinned(nodeId, false);
        return;
      case 'group':
        this.groupPicked(this.picked.has(nodeId) ? [...this.picked] : [nodeId]);
        return;
      case 'roll-up':
      case 'ungroup': {
        const group = this.graph.groupOf(nodeId);
        if (group !== undefined) this.runGroupAction(group.id, action);
        return;
      }
      case 'leave-group':
        this.callbacks.onBeforeChange();
        this.graph.leaveGroup(nodeId);
        this.callbacks.onDocumentChanged();
        return;
      case 'export-stl':
      case 'export-step':
        this.callbacks.onExport(nodeId, action === 'export-stl' ? 'stl' : 'step');
        return;
      case 'delete':
        this.deleteNode(nodeId);
        return;
      case 'delete-branch':
        this.deleteBranch(nodeId);
        return;
    }
  }

  /**
   * A list the feature keeps — its edges, its open faces — as one row: how
   * many, and a button that brings the list out as a node of its own or, once
   * out, folds it back in (`src/core/lists.ts`).
   */
  private listControl(nodeId: NodeId, port: PortId, out: boolean): HTMLElement {
    const holder = document.createElement('span');
    holder.className = 'port-list';
    const count = document.createElement('span');
    count.className = 'port-hint';
    count.textContent = describeList(this.graph, nodeId, port);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'port-fold';
    button.dataset.fold = out ? 'in' : 'out';
    const refusal = out ? foldRefusal(this.graph, nodeId, port) : null;
    button.textContent = out ? 'fold' : 'expand';
    button.title = refusal ?? (out ? 'Take the list back into this node' : 'Bring the list out as a node of its own');
    button.disabled = refusal !== null;
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      this.callbacks.onBeforeChange();
      const made = out ? null : expandList(this.graph, nodeId, port);
      if (out) foldList(this.graph, nodeId, port);
      this.callbacks.onDocumentChanged();
      if (made !== null) this.reveal(made);
    });
    holder.append(count, button);
    return holder;
  }

  /** From an avatar to the parameter it shows. */
  private goToSource(nodeId: NodeId): void {
    const source = avatarRoot(this.graph, nodeId);
    if (source === null || source === nodeId) return;
    for (let hiding = this.boxOf(source); hiding !== undefined; hiding = this.boxOf(source)) {
      this.setRolledUp(hiding, false);
      this.rebuild();
    }
    this.select(source);
    this.reveal(source);
  }

  /**
   * Takes a node out and joins what it was reading to what was reading it.
   *
   * What became of the wires is the part of a deletion nobody can see — the
   * node it happened to has gone — so it is said out loud.
   */
  private deleteNode(nodeId: NodeId): void {
    this.callbacks.onBeforeChange();
    // A split's pieces stand for what it made, and go with it. Healed out
    // first, so what was built on the front is built on the whole body after,
    // as it would be with the split suppressed.
    for (const piece of piecesOf(this.graph, nodeId).values()) removeAndHeal(this.graph, piece);
    // A parameter's avatars are it, shown elsewhere, and go with it. Healed
    // out first, so what they fed is counted as what the parameter fed.
    for (const avatar of avatarsOf(this.graph, nodeId)) removeAndHeal(this.graph, avatar);
    // The avatars an expression made to read its parameters are part of it.
    if (isExpression(this.graph, nodeId))
      for (const feeder of feedersOf(this.graph, nodeId)) this.graph.removeNode(feeder);
    const { healed, stranded } = removeAndHeal(this.graph, nodeId);
    if (this.selected === nodeId) this.select(null);
    this.callbacks.onDocumentChanged();

    const said: string[] = [];
    if (healed > 0) said.push(`${healed} rewired`);
    if (stranded > 0) said.push(`${stranded} left without an input`);
    if (said.length > 0) this.notify(said.join(' · '), stranded > 0);
  }

  /** The node and everything that would have nothing left to read without it. */
  private deleteBranch(nodeId: NodeId): void {
    const going = branchOf(this.graph, nodeId);

    this.callbacks.onBeforeChange();
    for (const id of going) this.graph.removeNode(id);
    if (this.selected !== null && going.has(this.selected)) this.select(null);
    this.callbacks.onDocumentChanged();
    this.notify(`${going.size} node${going.size === 1 ? '' : 's'} deleted`, false);
  }

  // ---------------------------------------------------------------- rendering

  rebuild(): void {
    // The menu is about a node in the document as it was a moment ago.
    this.closeMenu();

    for (const view of this.views.values()) view.element.remove();
    this.views.clear();
    for (const box of this.boxes.values()) box.element.remove();
    this.boxes.clear();
    for (const frame of this.frames.values()) frame.remove();
    this.frames.clear();
    for (const wire of this.wires.values()) {
      wire.visible.remove();
      wire.hit.remove();
    }
    this.wires.clear();

    // Whatever was picked or selected may have gone with an undo.
    for (const id of [...this.picked]) if (this.graph.getNode(id) === undefined) this.picked.delete(id);
    if (this.selectedGroup !== null && this.graph.getGroup(this.selectedGroup) === undefined) {
      this.selectedGroup = null;
    }

    this.display = groupDisplay(this.graph);
    const hidden = new Set<NodeId>();
    // Outer frames first, so an inner one is drawn over the one it sits in.
    const depth = (id: GroupId): number => this.graph.groupChain(id).length;
    const groups = this.graph.allGroups().sort((a, b) => depth(a.id) - depth(b.id));
    for (const group of groups) {
      const kind = this.display.get(group.id);
      if (kind === 'box') {
        for (const member of this.graph.nodesIn(group.id)) hidden.add(member);
        this.createBoxView(group.id);
      } else if (kind === 'open' || kind === 'loose') {
        this.createFrame(group.id);
      }
    }
    for (const node of this.graph.allNodes()) {
      if (!hidden.has(node.id)) this.createNodeView(node.id);
    }
    for (const edge of this.graph.allEdges()) {
      // A wire between two nodes inside the same box is inside the box.
      const from = this.boxOf(edge.from.node);
      if (from !== undefined && from === this.boxOf(edge.to.node)) continue;
      this.createWire(edge);
    }
    this.positionFrames();

    this.applySelection();
    this.applyRollback();
  }

  private createNodeView(nodeId: NodeId): void {
    const node = this.graph.requireNode(nodeId);
    const schema = this.graph.schemaOf(nodeId);

    const element = document.createElement('div');
    element.className = 'node';
    element.dataset.nodeId = nodeId;
    // Greyed, and still there: a suppressed feature is held back, not removed.
    if (node.suppressed === true) element.dataset.suppressed = 'true';
    element.style.width = `${NODE_WIDTH}px`;
    element.style.height = `${nodeHeight(schema)}px`;

    const header = document.createElement('div');
    header.className = 'node-header';
    header.style.height = `${HEADER_HEIGHT}px`;
    header.dataset.dragHandle = 'true';

    const avatar = isAvatar(this.graph, nodeId);
    const title = document.createElement('span');
    title.className = 'node-title';
    if (avatar) {
      // Named by its parameter, and a way back to it.
      element.classList.add('node-avatar');
      title.textContent = avatarName(this.graph, nodeId);
      title.title = 'Avatar — follows its parameter. Double-click to go to it';
    } else {
      title.textContent = node.label ?? schema.label;
      title.title = 'Double-click to rename';
    }
    title.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      if (avatar) this.goToSource(nodeId);
      else this.beginRename(nodeId);
    });

    // Colour and name the node by what it makes, so a Body reads as a Body.
    const kind = nodeKind(schema);
    let badge: HTMLElement | null = null;
    if (kind !== null) {
      element.dataset.kind = kind.type;
      badge = document.createElement('span');
      badge.className = 'node-kind';
      badge.textContent = kind.label;
    }

    const statusEl = document.createElement('span');
    statusEl.className = 'node-status';
    // On a node a suppression turned off, the status names the suppressed
    // node, and clicking it goes there: who did this is one click away.
    statusEl.addEventListener('pointerdown', (event) => {
      if (statusEl.dataset.suppressor !== undefined) event.stopPropagation();
    });
    statusEl.addEventListener('click', (event) => {
      const suppressor = statusEl.dataset.suppressor;
      if (suppressor === undefined || this.graph.getNode(suppressor) === undefined) return;
      event.stopPropagation();
      this.select(suppressor);
      this.reveal(suppressor);
    });

    // Only a node that can put something on screen gets the control.
    // A node whose bodies are handed on by pieces has none of its own to show:
    // each piece has the eye.
    // A plane counts: it is drawn across the model, and nothing else hides it.
    const drawable =
      (schema.outputs.some((port) => port.type === 'geometry' || port.type === 'sketch') ||
        drawsPlane(this.graph, nodeId)) &&
      piecesOf(this.graph, nodeId).size === 0;
    let eye: HTMLElement | null = null;
    if (drawable) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'node-eye';
      button.title = 'Show or hide this result';
      button.textContent = '◉';
      button.addEventListener('pointerdown', (event) => event.stopPropagation());
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        this.callbacks.onBeforeChange();
        // Two clicks put the node back where it was found, rather than pinning
        // it to the opposite of what it started at. Pinning "hidden" on a node
        // the model was hiding anyway looks like nothing has happened, and then
        // bites later: rolled back to that node, or reached by a dialog, it is
        // the one thing that should be on screen and is not.
        const pinned = this.graph.requireNode(nodeId).visible !== undefined;
        this.graph.setVisibility(nodeId, pinned ? undefined : !this.shownNodes.has(nodeId));
        this.callbacks.onDocumentChanged();
      });
      eye = button;
    }

    // A node the person put somewhere says so, and pressing the pin hands it
    // back to the layout.
    let pin: HTMLElement | null = null;
    if (this.graph.requireNode(nodeId).pinned === true) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'node-pin';
      button.title = 'Placed by hand — click to let the layout place it';
      button.setAttribute('aria-label', 'Unpin');
      button.innerHTML =
        '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 1.5h4l-.6 3.2 1.8 1.6H2.8l1.8-1.6z M6 6.3v4.2"/></svg>';
      button.addEventListener('pointerdown', (event) => event.stopPropagation());
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        this.callbacks.onBeforeChange();
        this.graph.setPinned(nodeId, false);
      });
      pin = button;
    }

    header.append(title);
    if (badge !== null) header.append(badge);
    header.append(statusEl);
    if (pin !== null) header.append(pin);
    if (eye !== null) header.append(eye);
    element.append(header);
    this.paintColourDot(element, nodeId);

    const fields = new Map<string, HTMLInputElement | HTMLSelectElement>();
    let readout: HTMLElement | undefined;
    const layout = portLayout(schema);
    for (let row = 0; row < layout.rows; row++) {
      const rowEl = document.createElement('div');
      rowEl.className = 'node-row';
      rowEl.style.top = `${HEADER_HEIGHT + row * ROW_HEIGHT}px`;
      rowEl.style.height = `${ROW_HEIGHT}px`;

      const input = layout.inputAt[row];
      if (input !== undefined && avatar) {
        // No port to grab: the link is not the person's to pull off. Only the
        // value it brings is shown, and it cannot be typed over.
        const label = document.createElement('span');
        label.className = 'port-label';
        label.textContent = input.label;
        readout = document.createElement('span');
        readout.className = 'port-value port-readout';
        readout.title = avatarSource(this.graph, nodeId) === null ? 'What it showed is gone' : 'Set at its source';
        readout.textContent = avatarReading(this.graph, nodeId, valueOf);
        rowEl.append(label, readout);
      } else if (input !== undefined) {
        const dot = document.createElement('div');
        dot.className = `port port-in type-${input.type}`;
        dot.dataset.nodeId = nodeId;
        dot.dataset.portId = input.id;
        dot.dataset.direction = 'input';
        dot.style.top = `${portCentreY(row)}px`;
        element.append(dot);

        const label = document.createElement('span');
        label.className = 'port-label';
        label.textContent = input.label;
        rowEl.append(label);

        const wired = this.graph.incomingEdge(nodeId, input.id) !== undefined;
        const list = foldableList(this.graph, nodeId, input.id);
        if (input.id === 'formula' && isExpression(this.graph, nodeId)) {
          // The formula fills the row; its name would only crowd it.
          label.remove();
          const field = this.formulaField(nodeId);
          rowEl.append(field);
          fields.set(input.id, field);
        } else if (list !== null && (!wired || expandedList(this.graph, nodeId, input.id) !== null)) {
          rowEl.append(this.listControl(nodeId, input.id, wired));
        } else if (!wired && input.options !== undefined) {
          const choice = document.createElement('select');
          choice.className = 'port-choice';
          for (const option of input.options) {
            const item = document.createElement('option');
            item.value = option;
            item.textContent = option;
            choice.append(item);
          }
          choice.value = String(this.graph.inputValue(nodeId, input.id) ?? input.options[0]);
          choice.addEventListener('pointerdown', (event) => event.stopPropagation());
          choice.addEventListener('change', () => {
            this.callbacks.onBeforeChange();
            this.graph.setInput(nodeId, input.id, choice.value);
            this.callbacks.onDocumentChanged();
          });
          rowEl.append(choice);
          // A dialog sets these too — an extrude's operation, chosen for it —
          // and the graph must not go on showing the value it had before.
          fields.set(input.id, choice);
        } else if (!wired && input.type === 'number') {
          const field = document.createElement('input');
          field.type = 'number';
          field.className = 'port-value';
          // A port with no default — a formula's name with nothing linked —
          // shows as empty, not as a zero the node would not use.
          const literal = this.graph.inputValue(nodeId, input.id);
          field.value = literal === null ? '' : String(literal);
          field.addEventListener('pointerdown', (event) => event.stopPropagation());

          let captured = false;
          field.addEventListener('focus', () => {
            captured = false;
          });
          field.addEventListener('input', () => {
            const next = Number(field.value);
            if (Number.isNaN(next)) return;
            // One snapshot per editing session, not per keystroke.
            if (!captured) {
              captured = true;
              this.callbacks.onBeforeChange();
            }
            this.graph.setInput(nodeId, input.id, next);
            this.callbacks.onDocumentChanged();
          });
          rowEl.append(field);
          fields.set(input.id, field);
        } else if (!wired) {
          const hint = document.createElement('span');
          hint.className = 'port-hint';
          hint.textContent = describeLiteral(this.graph.inputValue(nodeId, input.id));
          rowEl.append(hint);
        }
      }

      const output = layout.outputAt[row];
      if (output !== undefined) {
        const dot = document.createElement('div');
        dot.className = `port port-out type-${output.type}`;
        dot.dataset.nodeId = nodeId;
        dot.dataset.portId = output.id;
        dot.dataset.direction = 'output';
        dot.style.top = `${portCentreY(row)}px`;
        element.append(dot);

        const label = document.createElement('span');
        label.className = 'output-label';
        label.textContent = output.label;
        rowEl.append(label);
      }

      element.append(rowEl);
    }

    this.canvas.append(element);
    this.views.set(nodeId, {
      element,
      ...(readout === undefined ? {} : { readout }),
      schema,
      statusEl,
      fields,
      eye,
      ports: this.portSignature(nodeId),
    });
    this.positionNode(nodeId);
  }

  // ------------------------------------------------------------------- groups

  /**
   * A rolled-up group: one box, showing the ports its members are wired
   * through. Each port dot is the member's own port, so wiring to the box is
   * wiring to the member; the box is not a node of its own.
   */
  private createBoxView(groupId: GroupId): void {
    const group = this.graph.requireGroup(groupId);
    const box = rollupBox(this.graph, group);

    const element = document.createElement('div');
    element.className = 'node node-rollup';
    element.dataset.groupId = groupId;
    element.style.width = `${NODE_WIDTH}px`;
    element.style.height = `${box.height}px`;

    const header = document.createElement('div');
    header.className = 'node-header';
    header.style.height = `${HEADER_HEIGHT}px`;
    header.dataset.dragHandle = 'true';

    header.append(this.chevron(groupId, true));

    const title = document.createElement('span');
    title.className = 'node-title';
    title.textContent = groupName(this.graph, group);
    title.title = 'Double-click to rename';
    title.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      this.beginGroupRename(groupId);
    });
    header.append(title);

    const count = document.createElement('span');
    count.className = 'node-kind rollup-count';
    count.textContent = `${this.graph.nodesIn(groupId).length} nodes`;
    header.append(count);

    const statusEl = document.createElement('span');
    statusEl.className = 'node-status';
    header.append(statusEl);
    element.append(header);

    for (let row = 0; row < box.rows; row++) {
      const rowEl = document.createElement('div');
      rowEl.className = 'node-row';
      rowEl.style.top = `${HEADER_HEIGHT + row * ROW_HEIGHT}px`;
      rowEl.style.height = `${ROW_HEIGHT}px`;

      const input = box.boundary.inputs[row];
      if (input !== undefined) {
        const dot = document.createElement('div');
        dot.className = `port port-in type-${input.type}`;
        dot.dataset.nodeId = input.node;
        dot.dataset.portId = input.port;
        dot.dataset.direction = 'input';
        dot.style.top = `${portCentreY(row)}px`;
        element.append(dot);
        const label = document.createElement('span');
        label.className = 'port-label';
        label.textContent = input.label;
        rowEl.append(label);
      }

      const output = box.boundary.outputs[row];
      if (output !== undefined) {
        const dot = document.createElement('div');
        dot.className = `port port-out type-${output.type}`;
        dot.dataset.nodeId = output.node;
        dot.dataset.portId = output.port;
        dot.dataset.direction = 'output';
        dot.style.top = `${portCentreY(row)}px`;
        element.append(dot);
        const label = document.createElement('span');
        label.className = 'output-label';
        label.textContent = output.label;
        rowEl.append(label);
      }
      element.append(rowEl);
    }

    this.canvas.append(element);
    this.boxes.set(groupId, { element, box, statusEl });
    this.positionBox(groupId);
  }

  /** The button that rolls a group up or opens it out. */
  private chevron(groupId: GroupId, rolledUp: boolean): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'group-toggle';
    button.title = rolledUp ? 'Expand' : 'Roll up';
    button.setAttribute('aria-label', button.title);
    button.textContent = rolledUp ? '▸' : '▾';
    button.addEventListener('pointerdown', (event) => event.stopPropagation());
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      this.setRolledUp(groupId, !rolledUp);
    });
    return button;
  }

  /**
   * An open group: a shaded frame fitting everything it holds, with its name
   * and the button that rolls it up in the top-left corner. The layout keeps
   * everything not in the group out of the frame, so the frame says truly
   * what is in it. Only the title bar takes the pointer; the rest lets clicks
   * through to the nodes and the canvas behind.
   */
  private createFrame(groupId: GroupId): void {
    const group = this.graph.requireGroup(groupId);
    const loose = this.display.get(groupId) === 'loose';

    const frame = document.createElement('div');
    frame.className = loose ? 'group-frame group-frame-loose' : 'group-frame';
    frame.dataset.groupFrame = groupId;

    const bar = document.createElement('div');
    bar.className = 'group-bar';
    bar.dataset.groupId = groupId;
    bar.dataset.dragHandle = 'true';
    bar.style.height = `${GROUP_HEADER}px`;

    // A group that cannot be kept together cannot be one box either; it says
    // why rather than offering a button that does nothing.
    if (!loose) bar.append(this.chevron(groupId, false));

    const title = document.createElement('span');
    title.className = 'group-title';
    title.textContent = groupName(this.graph, group);
    title.title = 'Click to pick what is in it · double-click to rename';
    title.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      this.beginGroupRename(groupId);
    });
    bar.append(title);

    if (group.pinned === true) {
      const pin = document.createElement('span');
      pin.className = 'group-pinned';
      pin.textContent = 'placed by hand';
      bar.append(pin);
    }

    if (loose) {
      const between = betweenNode(this.graph, new Set(this.graph.nodesIn(groupId)));
      const note = document.createElement('span');
      note.className = 'group-note';
      const name =
        between === null ? 'another group' : (this.graph.getNode(between)?.label ?? this.graph.schemaOf(between).label);
      note.textContent = `can't keep together: ${name} is wired between`;
      bar.append(note);
    }

    frame.append(bar);
    // Behind the wires and the nodes, so nothing it holds is covered.
    this.canvas.insertBefore(frame, this.wireLayer);
    this.frames.set(groupId, frame);
  }

  /** Where a frame is: round whatever it holds, as it stands now. */
  private frameRect(groupId: GroupId): { left: number; top: number; right: number; bottom: number } | null {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    const take = (l: number, t: number, r: number, b: number): void => {
      left = Math.min(left, l);
      top = Math.min(top, t);
      right = Math.max(right, r);
      bottom = Math.max(bottom, b);
    };
    const seen = new Set<string>();
    for (const nodeId of this.graph.nodesIn(groupId)) {
      const unit = unitWithin(this.graph, this.display, groupId, nodeId);
      if (unit === null) continue;
      const key = `${unit.kind}:${unit.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (unit.kind === 'node') {
        const at = this.graph.requireNode(nodeId).position;
        take(at.x, at.y, at.x + NODE_WIDTH, at.y + nodeHeight(this.graph.schemaOf(nodeId)));
      } else if (this.display.get(unit.id) === 'box') {
        const at = this.graph.requireGroup(unit.id).position;
        const height = this.boxes.get(unit.id)?.box.height ?? 0;
        take(at.x, at.y, at.x + NODE_WIDTH, at.y + height);
      } else {
        const inner = this.frameRect(unit.id);
        if (inner !== null) take(inner.left, inner.top, inner.right, inner.bottom);
      }
    }
    if (!Number.isFinite(left)) return null;
    return {
      left: left - GROUP_PAD,
      top: top - GROUP_PAD - GROUP_HEADER,
      right: right + GROUP_PAD,
      bottom: bottom + GROUP_PAD,
    };
  }

  private positionFrames(): void {
    for (const [groupId, frame] of this.frames) {
      if (this.graph.getGroup(groupId) === undefined) continue;
      const rect = this.frameRect(groupId);
      if (rect === null) continue;
      frame.style.left = `${rect.left}px`;
      frame.style.top = `${rect.top}px`;
      frame.style.width = `${rect.right - rect.left}px`;
      frame.style.height = `${rect.bottom - rect.top}px`;
    }
  }

  /** The rolled-up group whose box this node is drawn in, if any. */
  private boxOf(nodeId: NodeId): GroupId | undefined {
    return rolledUpGroupOf(this.graph, nodeId, this.display)?.id;
  }

  private positionBox(groupId: GroupId): void {
    const view = this.boxes.get(groupId);
    const group = this.graph.getGroup(groupId);
    if (view === undefined || group === undefined) return;
    view.element.style.left = `${group.position.x}px`;
    view.element.style.top = `${group.position.y}px`;
  }

  /**
   * Gathers what is picked into a group, rolled up: grouping is asked for to
   * tidy. A group whose nodes are all picked goes in whole, so boxes can be
   * gathered into a bigger box.
   */
  groupPicked(nodeIds: readonly NodeId[]): void {
    const plan = planGroup(this.graph, nodeIds);
    if (typeof plan === 'string') {
      this.flash(plan);
      return;
    }
    this.callbacks.onBeforeChange();
    const group = makeGroup(this.graph, plan);
    this.graph.setGroupCollapsed(group.id, true);
    this.picked.clear();
    this.select(null);
    this.selectGroup(group.id);
    const count = plan.nodes.length + plan.groups.length;
    this.notify(`${count} rolled up into ${groupName(this.graph, group)} — ▸ opens it`, false);
  }

  private setRolledUp(groupId: GroupId, rolledUp: boolean): void {
    const group = this.graph.getGroup(groupId);
    if (group === undefined) return;
    if (rolledUp) {
      const between = betweenNode(this.graph, new Set(this.graph.nodesIn(groupId)));
      if (between !== null) {
        const name = this.graph.getNode(between)?.label ?? this.graph.schemaOf(between).label;
        this.flash(`${name} is wired between its nodes`);
        return;
      }
      this.callbacks.onBeforeChange();
      // The box goes where the frame's corner was, which is where the eye is.
      const rect = this.frameRect(groupId);
      if (rect !== null && group.pinned !== true) {
        this.graph.setGroupPosition(groupId, { x: rect.left, y: rect.top });
      }
      this.graph.setGroupCollapsed(groupId, true);
      return;
    }
    this.callbacks.onBeforeChange();
    expandGroup(this.graph, groupId);
  }

  private beginGroupRename(groupId: GroupId): void {
    const host =
      this.boxes.get(groupId)?.element.querySelector<HTMLElement>('.node-title') ??
      this.frames.get(groupId)?.querySelector<HTMLElement>('.group-title');
    if (host === null || host === undefined) return;
    const group = this.graph.requireGroup(groupId);

    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'node-rename';
    field.value = group.label ?? '';
    field.placeholder = defaultGroupName(this.graph, group);
    field.addEventListener('pointerdown', (event) => event.stopPropagation());
    field.addEventListener('dblclick', (event) => event.stopPropagation());

    let settled = false;
    const finish = (commit: boolean): void => {
      if (settled) return;
      settled = true;
      if (!commit) {
        field.replaceWith(host);
        return;
      }
      this.callbacks.onBeforeChange();
      this.graph.setGroupLabel(groupId, field.value);
    };
    field.addEventListener('blur', () => finish(true));
    field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      else if (event.key === 'Escape') finish(false);
    });
    host.replaceWith(field);
    field.focus();
    field.select();
  }

  /** Where a wire meets an output, in graph space: on the node, or its box. */
  private outputAnchor(ref: PortRef): { x: number; y: number } {
    const group = rolledUpGroupOf(this.graph, ref.node, this.display);
    const box = group === undefined ? undefined : this.boxes.get(group.id);
    if (group !== undefined && box !== undefined) {
      return { x: group.position.x + NODE_WIDTH, y: group.position.y + box.box.outputY(ref.node, ref.port) };
    }
    const node = this.graph.requireNode(ref.node);
    return {
      x: node.position.x + NODE_WIDTH,
      y: node.position.y + outputPortY(this.graph.schemaOf(ref.node), ref.port),
    };
  }

  private inputAnchor(ref: PortRef): { x: number; y: number } {
    const group = rolledUpGroupOf(this.graph, ref.node, this.display);
    const box = group === undefined ? undefined : this.boxes.get(group.id);
    if (group !== undefined && box !== undefined) {
      return { x: group.position.x, y: group.position.y + box.box.inputY(ref.node, ref.port) };
    }
    const node = this.graph.requireNode(ref.node);
    return { x: node.position.x, y: node.position.y + inputPortY(this.graph.schemaOf(ref.node), ref.port) };
  }

  private positionNode(nodeId: NodeId): void {
    const view = this.views.get(nodeId);
    if (view === undefined) return;
    const node = this.graph.requireNode(nodeId);
    view.element.style.left = `${node.position.x}px`;
    view.element.style.top = `${node.position.y}px`;
  }

  private createWire(edge: Edge): void {
    const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    hit.setAttribute('class', 'wire-hit');
    hit.dataset.edgeId = edge.id;

    const visible = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    visible.setAttribute('class', 'wire');
    // The wire an avatar stands in for: there, but not drawn unless one of
    // its ends is selected, and never there to be clicked off.
    if (isAvatarLink(this.graph, edge)) {
      hit.classList.add('wire-avatar');
      visible.classList.add('wire-avatar');
      visible.dataset.from = edge.from.node;
      visible.dataset.to = edge.to.node;
    }

    this.wireLayer.append(hit, visible);
    this.wires.set(edge.id, { visible, hit });
    this.updateWire(edge);
  }

  private updateWire(edge: Edge): void {
    const wire = this.wires.get(edge.id);
    if (wire === undefined) return;

    const from = this.outputAnchor(edge.from);
    const to = this.inputAnchor(edge.to);
    const path = wirePath(from.x, from.y, to.x, to.y);

    wire.visible.setAttribute('d', path);
    wire.hit.setAttribute('d', path);
  }

  private redrawWiresFor(nodeId: NodeId): void {
    for (const edge of this.graph.incomingEdges(nodeId)) this.updateWire(edge);
    for (const edge of this.graph.outgoingEdges(nodeId)) this.updateWire(edge);
  }

  private applyTransform(): void {
    this.canvas.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
    this.container.style.backgroundSize = `${22 * this.zoom}px ${22 * this.zoom}px`;
    this.container.style.backgroundPosition = `${this.pan.x}px ${this.pan.y}px`;
    this.hud.textContent = `${Math.round(this.zoom * 100)}%`;
  }

  // -------------------------------------------------------------- interaction

  private toGraphPoint(event: MouseEvent): { x: number; y: number } {
    const rect = this.container.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - this.pan.x) / this.zoom,
      y: (event.clientY - rect.top - this.pan.y) / this.zoom,
    };
  }

  private onPointerDown(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    if (target.closest('.menu') !== null) return;
    this.closeMenu();

    // The middle button pans, wherever it is pressed, so the left button is
    // free to select — on a node, or by dragging a box across the canvas.
    if (event.button === 1) {
      // Also keeps the browser's own middle-button autoscroll from starting.
      event.preventDefault();
      this.container.focus();
      this.drag = {
        kind: 'pan',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        panX: this.pan.x,
        panY: this.pan.y,
      };
      this.container.classList.add('editor-panning');
      this.container.setPointerCapture(event.pointerId);
      return;
    }
    // Right-clicking a node's header would otherwise start dragging it out from
    // under its own menu.
    if (event.button !== 0) return;
    this.container.focus();

    const port = target.closest<HTMLElement>('.port');
    if (port !== null) {
      event.preventDefault();
      this.startWireDrag(event, port);
      return;
    }

    const wireHit = target.closest<SVGPathElement>('.wire-hit');
    if (wireHit !== null && wireHit.dataset.edgeId !== undefined) {
      event.preventDefault();
      this.callbacks.onBeforeChange();
      this.graph.disconnect(wireHit.dataset.edgeId);
      this.callbacks.onDocumentChanged();
      return;
    }

    // A rolled-up box, or an open group's title bar: the group as a whole.
    const groupEl = target.closest<HTMLElement>('[data-group-id]');
    if (groupEl !== null && groupEl.dataset.groupId !== undefined) {
      const groupId = groupEl.dataset.groupId;
      const group = this.graph.getGroup(groupId);
      if (group === undefined) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        event.preventDefault();
        this.pickAll(this.graph.nodesIn(groupId), true);
        return;
      }
      this.selectGroup(groupId);
      if (target.closest('[data-drag-handle]') !== null) {
        event.preventDefault();
        const point = this.toGraphPoint(event);
        this.drag = {
          kind: 'group',
          pointerId: event.pointerId,
          groupId,
          offsetX: point.x - group.position.x,
          offsetY: point.y - group.position.y,
          captured: false,
        };
      }
      return;
    }

    const nodeEl = target.closest<HTMLElement>('.node');
    if (nodeEl !== null && nodeEl.dataset.nodeId !== undefined) {
      const nodeId = nodeEl.dataset.nodeId;
      // Shift or Ctrl adds to what is picked, for grouping, rather than
      // starting over; it does not start a drag, so a click that missed by a
      // pixel cannot move the node.
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        event.preventDefault();
        this.togglePicked(nodeId);
        return;
      }
      this.select(nodeId);
      if (target.closest('[data-drag-handle]') !== null) {
        event.preventDefault();
        const node = this.graph.requireNode(nodeId);
        const point = this.toGraphPoint(event);
        this.drag = {
          kind: 'node',
          pointerId: event.pointerId,
          nodeId,
          offsetX: point.x - node.position.x,
          offsetY: point.y - node.position.y,
          captured: false,
        };
      }
      return;
    }

    {
      // Dragging across the background picks every node the box touches;
      // with Shift or Ctrl, on top of what is picked already. A click that
      // goes nowhere picks nothing, which is how a selection is let go of.
      event.preventDefault();
      const additive = event.shiftKey || event.ctrlKey || event.metaKey;
      if (!additive) this.select(null);
      const start = this.toGraphPoint(event);
      const element = document.createElement('div');
      element.className = 'editor-marquee';
      this.canvas.append(element);
      this.drag = {
        kind: 'marquee',
        pointerId: event.pointerId,
        startX: start.x,
        startY: start.y,
        before: new Set(this.picked),
        element,
      };
      this.updateMarquee(start);
      this.container.setPointerCapture(event.pointerId);
    }
  }

  private startWireDrag(event: PointerEvent, port: HTMLElement): void {
    const nodeId = port.dataset.nodeId;
    const portId = port.dataset.portId;
    if (nodeId === undefined || portId === undefined) return;

    const isOutput = port.dataset.direction === 'output';
    let origin: PortRef = { node: nodeId, port: portId };

    if (!isOutput) {
      // Grabbing a connected input detaches the wire and keeps dragging its source.
      const existing = this.graph.incomingEdge(nodeId, portId);
      if (existing !== undefined) {
        origin = existing.from;
        this.callbacks.onBeforeChange();
        this.graph.disconnect(existing.id);
        this.callbacks.onDocumentChanged();
        this.beginGhost(event, origin, true);
        return;
      }
    }

    this.beginGhost(event, origin, isOutput);
  }

  private beginGhost(event: PointerEvent, origin: PortRef, fromOutput: boolean): void {
    this.drag = { kind: 'wire', pointerId: event.pointerId, origin, fromOutput };
    this.ghost = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    this.ghost.setAttribute('class', 'wire wire-ghost');
    this.wireLayer.append(this.ghost);
    this.container.setPointerCapture(event.pointerId);
    this.updateGhost(event);
  }

  private updateGhost(event: PointerEvent): void {
    if (this.drag?.kind !== 'wire' || this.ghost === null) return;

    const cursor = this.toGraphPoint(event);

    if (this.drag.fromOutput) {
      const { x, y } = this.outputAnchor(this.drag.origin);
      this.ghost.setAttribute('d', wirePath(x, y, cursor.x, cursor.y));
    } else {
      const { x, y } = this.inputAnchor(this.drag.origin);
      this.ghost.setAttribute('d', wirePath(cursor.x, cursor.y, x, y));
    }
  }

  private onPointerMove(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || drag.pointerId !== event.pointerId) return;

    // A node or group takes the pointer only once it moves: captured at the
    // press, the browser retargets the click to the container, and a double
    // click on a title never reaches the title to rename it.
    if ((drag.kind === 'node' || drag.kind === 'group') && !this.container.hasPointerCapture(event.pointerId)) {
      this.container.setPointerCapture(event.pointerId);
    }

    if (drag.kind === 'pan') {
      this.pan.x = drag.panX + (event.clientX - drag.startX);
      this.pan.y = drag.panY + (event.clientY - drag.startY);
      this.applyTransform();
      return;
    }

    if (drag.kind === 'node') {
      const point = this.toGraphPoint(event);
      const next = {
        x: Math.round(point.x - drag.offsetX),
        y: Math.round(point.y - drag.offsetY),
      };
      const current = this.graph.requireNode(drag.nodeId).position;
      if (next.x === current.x && next.y === current.y) return;

      // One snapshot per drag, taken only once the node actually moves.
      if (!drag.captured) {
        drag.captured = true;
        this.callbacks.onBeforeChange();
      }
      this.graph.setPosition(drag.nodeId, next);
      this.callbacks.onNodeDragged?.(drag.nodeId, next);
      return;
    }

    if (drag.kind === 'group') {
      const point = this.toGraphPoint(event);
      const next = {
        x: Math.round(point.x - drag.offsetX),
        y: Math.round(point.y - drag.offsetY),
      };
      const current = this.graph.requireGroup(drag.groupId).position;
      if (next.x === current.x && next.y === current.y) return;
      if (!drag.captured) {
        drag.captured = true;
        this.callbacks.onBeforeChange();
      }
      // An open group carries everything in it along; a box has nothing
      // drawn inside it to carry.
      if (this.display.get(drag.groupId) !== 'box') {
        const dx = next.x - current.x;
        const dy = next.y - current.y;
        for (const nodeId of this.graph.nodesIn(drag.groupId)) {
          const at = this.graph.requireNode(nodeId).position;
          this.graph.setPosition(nodeId, { x: at.x + dx, y: at.y + dy });
        }
        for (const inner of this.graph.allGroups()) {
          if (inner.id === drag.groupId || !this.graph.groupWithin(inner.id, drag.groupId)) continue;
          this.graph.setGroupPosition(inner.id, { x: inner.position.x + dx, y: inner.position.y + dy });
        }
      }
      this.graph.setGroupPosition(drag.groupId, next);
      this.callbacks.onGroupDragged?.(drag.groupId, next);
      return;
    }

    if (drag.kind === 'marquee') {
      this.updateMarquee(this.toGraphPoint(event));
      return;
    }

    this.updateGhost(event);
  }

  private onPointerUp(event: PointerEvent): void {
    const drag = this.drag;
    if (drag === null || drag.pointerId !== event.pointerId) return;

    if (drag.kind === 'wire') {
      // Asked of the editor's own document: it may be in a window of its own.
      const dropped = this.container.ownerDocument.elementFromPoint(event.clientX, event.clientY);
      const port = dropped?.closest<HTMLElement>('.port') ?? null;
      this.completeWire(drag, port);
    }

    this.endDrag();
    if (drag.kind === 'node') this.callbacks.onNodeDropped?.(drag.nodeId, drag.captured);
    if (drag.kind === 'group') this.callbacks.onGroupDropped?.(drag.groupId, drag.captured);
  }

  /** Picks what the marquee touches, on top of what was picked before it. */
  private updateMarquee(point: { x: number; y: number }): void {
    const drag = this.drag;
    if (drag?.kind !== 'marquee') return;
    const left = Math.min(drag.startX, point.x);
    const top = Math.min(drag.startY, point.y);
    const right = Math.max(drag.startX, point.x);
    const bottom = Math.max(drag.startY, point.y);
    Object.assign(drag.element.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
    });

    const touches = (x: number, y: number, w: number, h: number): boolean =>
      x < right && x + w > left && y < bottom && y + h > top;
    const picked = new Set(drag.before);
    for (const nodeId of this.views.keys()) {
      const node = this.graph.requireNode(nodeId);
      if (touches(node.position.x, node.position.y, NODE_WIDTH, nodeHeight(this.graph.schemaOf(nodeId)))) {
        picked.add(nodeId);
      }
    }
    for (const [groupId, view] of this.boxes) {
      const group = this.graph.requireGroup(groupId);
      if (touches(group.position.x, group.position.y, NODE_WIDTH, view.box.height)) {
        for (const member of this.graph.nodesIn(groupId)) picked.add(member);
      }
    }
    this.picked = picked;
    this.applySelection();
  }

  private completeWire(drag: Extract<Drag, { kind: 'wire' }>, port: HTMLElement | null): void {
    if (port === null) return;
    const nodeId = port.dataset.nodeId;
    const portId = port.dataset.portId;
    const isOutput = port.dataset.direction === 'output';
    if (nodeId === undefined || portId === undefined) return;
    if (isOutput === drag.fromOutput) {
      this.flash('Connect an output to an input');
      return;
    }

    const target: PortRef = { node: nodeId, port: portId };
    const from = drag.fromOutput ? drag.origin : target;
    const to = drag.fromOutput ? target : drag.origin;

    const problem = this.graph.canConnect(from, to);
    if (problem !== null) {
      this.flash(problem);
      return;
    }

    this.callbacks.onBeforeChange();
    this.graph.connect(from, to);
    this.callbacks.onDocumentChanged();
  }

  private endDrag(): void {
    if (this.drag !== null) {
      try {
        this.container.releasePointerCapture(this.drag.pointerId);
      } catch {
        // The pointer may already have been released; nothing to undo.
      }
    }
    this.ghost?.remove();
    this.ghost = null;
    if (this.drag?.kind === 'marquee') this.drag.element.remove();
    this.container.classList.remove('editor-panning');
    this.drag = null;
  }

  private onWheel(event: WheelEvent): void {
    event.preventDefault();
    this.closeMenu();
    const rect = this.container.getBoundingClientRect();
    const cursorX = event.clientX - rect.left;
    const cursorY = event.clientY - rect.top;

    const factor = Math.exp(-event.deltaY * 0.0015);
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.zoom * factor));
    if (next === this.zoom) return;

    this.pan.x = cursorX - (cursorX - this.pan.x) * (next / this.zoom);
    this.pan.y = cursorY - (cursorY - this.pan.y) * (next / this.zoom);
    this.zoom = next;
    this.applyTransform();
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.closeMenu();
      return;
    }

    const target = event.target as HTMLElement;
    if (target.tagName === 'INPUT') return;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g') {
      event.preventDefault();
      if (event.shiftKey) {
        const group =
          (this.selectedGroup === null ? undefined : this.graph.getGroup(this.selectedGroup)) ??
          (this.selected === null ? undefined : this.graph.groupOf(this.selected));
        if (group !== undefined) this.runGroupAction(group.id, 'ungroup');
        return;
      }
      this.groupPicked([...this.picked]);
      return;
    }

    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (this.selected === null) return;

    // The same deletion the menu offers, so the key and the entry mean one
    // thing: a fillet leaves the body it was rounding behind it.
    event.preventDefault();
    this.deleteNode(this.selected);
  }

  /** A line in the corner, where the zoom readout usually sits. */
  private notify(message: string, wrong: boolean): void {
    // A message clears the one before it, its timer included: left running,
    // that timer would take the new message down early, however recent.
    window.clearTimeout(this.hudReset);
    this.hud.textContent = message;
    this.hud.classList.toggle('editor-hud-error', wrong);
    this.hudReset = window.setTimeout(() => {
      this.hudReset = undefined;
      this.hud.classList.remove('editor-hud-error');
      this.applyTransform();
    }, 2200);
  }

  private flash(message: string): void {
    this.notify(message, true);
  }

  // ------------------------------------------------------------------ outward

  select(nodeId: NodeId | null): void {
    this.selectedGroup = null;
    this.picked = new Set(nodeId === null ? [] : [nodeId]);
    if (this.selected === nodeId) {
      this.applySelection();
      return;
    }
    this.selected = nodeId;
    this.applySelection();
    this.callbacks.onSelectionChanged(nodeId);
  }

  setSelection(nodeId: NodeId | null): void {
    if (this.selected === nodeId) return;
    this.selected = nodeId;
    this.selectedGroup = null;
    this.picked = new Set(nodeId === null ? [] : [nodeId]);
    this.applySelection();
  }

  /** Makes this the selected node without letting go of the others picked. */
  private setPrimary(nodeId: NodeId): void {
    this.picked.add(nodeId);
    this.selectedGroup = null;
    if (this.selected !== nodeId) {
      this.selected = nodeId;
      this.callbacks.onSelectionChanged(nodeId);
    }
    this.applySelection();
  }

  private togglePicked(nodeId: NodeId): void {
    if (this.picked.has(nodeId)) {
      this.picked.delete(nodeId);
      if (this.selected === nodeId) {
        const next = [...this.picked].pop() ?? null;
        this.selected = next;
        this.callbacks.onSelectionChanged(next);
      }
      this.applySelection();
      return;
    }
    this.setPrimary(nodeId);
  }

  private pickAll(nodeIds: readonly NodeId[], additive: boolean): void {
    if (!additive) this.picked.clear();
    for (const id of nodeIds) this.picked.add(id);
    this.selectedGroup = null;
    this.applySelection();
  }

  /**
   * A rolled-up box is selected as a box. The rest of the program is told
   * about no node, since the box is not one; its members are what is picked.
   */
  private selectGroup(groupId: GroupId): void {
    const group = this.graph.requireGroup(groupId);
    if (this.selected !== null) {
      this.selected = null;
      this.callbacks.onSelectionChanged(null);
    }
    this.selectedGroup = groupId;
    this.picked = new Set(this.graph.nodesIn(group.id));
    this.applySelection();
  }

  private applySelection(): void {
    for (const [nodeId, view] of this.views) {
      view.element.classList.toggle('node-selected', nodeId === this.selected);
      view.element.classList.toggle('node-picked', this.picked.size > 1 && this.picked.has(nodeId));
    }
    for (const [groupId, view] of this.boxes) {
      // The selection made elsewhere — a body clicked in the view — may be a
      // node inside the box, and the box is all there is to light up.
      const members = this.graph.getGroup(groupId) === undefined ? [] : this.graph.nodesIn(groupId);
      const holdsSelected = this.selected !== null && members.includes(this.selected);
      view.element.classList.toggle('node-selected', groupId === this.selectedGroup || holdsSelected);
    }
    for (const [groupId, frame] of this.frames) {
      frame.classList.toggle('group-selected', groupId === this.selectedGroup);
    }
    // Selecting a parameter or one of its avatars shows where the others are.
    const root = this.selected === null ? null : avatarRoot(this.graph, this.selected);
    for (const { visible } of this.wires.values()) {
      if (visible.dataset.from === undefined) continue;
      visible.classList.toggle('wire-avatar-shown', root !== null && visible.dataset.from === root);
    }
  }

  /**
   * Where in the history the view is, so the graph shows it: the node being
   * looked at is marked and everything treated as absent is dimmed.
   */
  setRolledBack(marker: NodeId | null, beyond: ReadonlySet<NodeId>): void {
    this.marker = marker;
    this.beyond = new Set(beyond);
    this.applyRollback();
  }

  private applyRollback(): void {
    for (const [nodeId, view] of this.views) {
      view.element.classList.toggle('node-marker', nodeId === this.marker);
      view.element.classList.toggle('node-beyond', this.beyond.has(nodeId));
    }
    for (const [groupId, view] of this.boxes) {
      const members = this.graph.getGroup(groupId) === undefined ? [] : this.graph.nodesIn(groupId);
      view.element.classList.toggle('node-marker', this.marker !== null && members.includes(this.marker));
      view.element.classList.toggle('node-beyond', members.length > 0 && members.every((id) => this.beyond.has(id)));
    }
  }

  /** Which nodes the last solve actually drew, so the eye can show the truth. */
  setShown(visible: readonly NodeId[]): void {
    this.shownNodes = new Set(visible);
    for (const [nodeId, view] of this.views) {
      if (view.eye === null) continue;
      const shown = this.shownNodes.has(nodeId);
      view.eye.textContent = shown ? '◉' : '○';
      view.eye.classList.toggle('node-eye-off', !shown);
    }
  }

  setStatuses(reports: readonly NodeReport[]): void {
    const byNode = new Map<NodeId, NodeReport>();
    for (const report of reports) byNode.set(report.nodeId, report);

    // What each suppressed node turned off, so the graph can say so: the
    // nodes, the empty wires to them, and on each the node that did it.
    const off = heldBack(this.graph, (id) => byNode.get(id)?.status);
    const turnedOff = new Map<NodeId, number>();
    for (const suppressor of off.nodes.values()) {
      turnedOff.set(suppressor, (turnedOff.get(suppressor) ?? 0) + 1);
    }
    const nameOf = (id: NodeId): string => {
      const node = this.graph.getNode(id);
      return node === undefined ? id : (node.label ?? this.graph.schemaOf(id).label);
    };

    for (const [nodeId, view] of this.views) {
      const report = byNode.get(nodeId);
      const status: NodeStatus | 'stale' = report?.status ?? 'stale';
      view.element.dataset.status = status;
      view.element.title = report?.error ?? '';
      const suppressor = off.nodes.get(nodeId);
      const count = turnedOff.get(nodeId) ?? 0;
      delete view.statusEl.dataset.suppressor;
      view.statusEl.title = '';
      delete view.element.dataset.heldBack;
      if (suppressor !== undefined) {
        view.element.dataset.heldBack = 'true';
        view.statusEl.dataset.suppressor = suppressor;
        view.statusEl.textContent = 'off';
        view.statusEl.title = `Turned off: ${nameOf(suppressor)} is suppressed. Click to go to it.`;
        view.element.title = view.statusEl.title;
      } else if (count > 0) {
        view.statusEl.textContent = `turns off ${count}`;
        view.statusEl.title = `Suppressed, so ${count === 1 ? 'one node' : `${count} nodes`} after it ${count === 1 ? 'has' : 'have'} nothing to work on`;
      } else {
        view.statusEl.textContent = status === 'error' ? 'error' : '';
      }
    }
    for (const [edgeId, wire] of this.wires) {
      wire.visible.classList.toggle('wire-held', off.edges.has(edgeId));
    }

    // A box reports the worst of what is inside it: an error hidden in a
    // rolled-up chain must still be seen.
    for (const [groupId, view] of this.boxes) {
      const members = this.graph.getGroup(groupId) === undefined ? [] : this.graph.nodesIn(groupId);
      const reports = members.map((id) => byNode.get(id));
      const failed = reports.find((report) => report?.status === 'error');
      const status: NodeStatus | 'stale' =
        failed !== undefined
          ? 'error'
          : reports.some((report) => report?.status === 'evaluated')
            ? 'evaluated'
            : reports.every((report) => report?.status === 'cached')
              ? 'cached'
              : (reports.find((report) => report !== undefined)?.status ?? 'stale');
      view.element.dataset.status = status;
      view.statusEl.textContent = status === 'error' ? 'error' : '';
      view.element.title =
        failed === undefined
          ? ''
          : `${this.graph.getNode(failed.nodeId)?.label ?? this.graph.schemaOf(failed.nodeId).label}: ${failed.error ?? 'failed'}`;
    }
  }

  /** Pan just enough to bring a node into view, keeping the current zoom. */
  reveal(nodeId: NodeId): void {
    const node = this.graph.getNode(nodeId);
    if (node === undefined) return;

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;

    // Where the node is going rather than where it is: a node just made is
    // gliding to its place, and revealing the start of the glide would leave
    // it off the edge by the time it arrives. A node inside a rolled-up box is
    // wherever the box is.
    const group = rolledUpGroupOf(this.graph, nodeId, this.display);
    const box = group === undefined ? undefined : this.boxes.get(group.id);
    const position =
      group !== undefined
        ? (this.callbacks.targetOf?.(unitOfGroup(group.id)) ?? group.position)
        : (this.callbacks.targetOf?.(nodeId) ?? node.position);
    const boxHeight = box?.box.height ?? nodeHeight(this.graph.schemaOf(nodeId));
    const left = this.pan.x + position.x * this.zoom;
    const top = this.pan.y + position.y * this.zoom;
    const right = left + NODE_WIDTH * this.zoom;
    const bottom = top + boxHeight * this.zoom;
    const margin = 32;

    if (right > width - margin) this.pan.x -= right - (width - margin);
    else if (left < margin) this.pan.x += margin - left;

    if (bottom > height - margin) this.pan.y -= bottom - (height - margin);
    else if (top < margin) this.pan.y += margin - top;

    this.applyTransform();
  }

  frame(): void {
    const nodes = this.graph.allNodes();
    if (nodes.length === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const node of nodes) {
      if (this.boxOf(node.id) !== undefined) continue;
      const schema = this.graph.schemaOf(node.id);
      minX = Math.min(minX, node.position.x);
      minY = Math.min(minY, node.position.y);
      maxX = Math.max(maxX, node.position.x + NODE_WIDTH);
      maxY = Math.max(maxY, node.position.y + nodeHeight(schema));
    }
    for (const group of this.graph.allGroups()) {
      const kind = this.display.get(group.id);
      if (kind === 'box') {
        minX = Math.min(minX, group.position.x);
        minY = Math.min(minY, group.position.y);
        maxX = Math.max(maxX, group.position.x + NODE_WIDTH);
        maxY = Math.max(maxY, group.position.y + rollupBox(this.graph, group).height);
      } else if (kind === 'open' || kind === 'loose') {
        const rect = this.frameRect(group.id);
        if (rect === null) continue;
        minX = Math.min(minX, rect.left);
        minY = Math.min(minY, rect.top);
        maxX = Math.max(maxX, rect.right);
        maxY = Math.max(maxY, rect.bottom);
      }
    }

    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;

    const margin = 40;
    const scale = Math.min(
      (width - margin * 2) / Math.max(maxX - minX, 1),
      (height - margin * 2) / Math.max(maxY - minY, 1),
    );

    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    this.pan.x = (width - (maxX - minX) * this.zoom) / 2 - minX * this.zoom;
    this.pan.y = (height - (maxY - minY) * this.zoom) / 2 - minY * this.zoom;
    this.applyTransform();
  }
}
