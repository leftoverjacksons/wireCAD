import { avatarName, avatarRoot, avatarsOf, isAvatar, isAvatarLink } from '../core/avatars.js';
import { piecesOf } from '../core/pieces.js';
import type { Graph } from '../core/graph.js';
import { betweenNode, canGroup, canLeaveGroup, groupName } from '../core/groups.js';
import { branchOf, passThroughOf } from '../core/rewire.js';
import type { DataType, GroupId, NodeId } from '../core/types.js';
import { typeLabel } from './kind.js';
import type { MenuItem } from './menu.js';

/**
 * What a node's context menu offers, worked out from the graph alone.
 *
 * This is a description rather than a menu: the editor draws it and calls back,
 * and the awkward part — what deleting this particular node will do to the rest
 * of the document — is decided here, where it can be tested without a browser.
 *
 * Nothing is left out because it cannot be done. An entry that would not work
 * says why instead, because "the menu does not have that today" and "that would
 * not mean anything for this node" look identical when the entry is missing.
 */

/**
 * Whether a node draws a plane across the model, which hiding it takes away.
 * A face's plane is not drawn — the face stands for it — and the three at the
 * origin are always drawn, belonging to no node anyone made.
 */
export function drawsPlane(graph: Graph, nodeId: NodeId): boolean {
  const type = graph.requireNode(nodeId).type;
  if (type === 'face.plane' || /^plane\.(xy|xz|yz)$/.test(type)) return false;
  return graph.schemaOf(nodeId).outputs.some((port) => port.type === 'plane');
}

export type NodeMenuAction =
  | 'edit'
  | 'roll-back'
  | 'return'
  | 'rename'
  | 'avatar'
  | 'go-to-source'
  | 'hide'
  | 'show'
  | 'auto'
  | 'suppress'
  | 'unsuppress'
  | 'unpin'
  | 'group'
  | 'roll-up'
  | 'ungroup'
  | 'leave-group'
  | 'export-stl'
  | 'export-step'
  | 'delete'
  | 'delete-branch';

/** A menu entry whose action is one this module knows about. */
export interface NodeMenuItem extends MenuItem {
  action: NodeMenuAction;
}

export interface NodeMenuState {
  /** Whether this build can reopen the node for editing. */
  editable: boolean;
  /** Whether the node's result is on screen, as the last solve left it. */
  shown: boolean;
  /** The point in the history the view is rolled back to, if it is. */
  rolledBackTo?: NodeId | null;
  /** Nodes picked together for grouping, this one among them or not. */
  picked?: readonly NodeId[];
}

function nameOf(graph: Graph, nodeId: NodeId): string {
  if (isAvatar(graph, nodeId)) return avatarName(graph, nodeId);
  return graph.getNode(nodeId)?.label ?? graph.schemaOf(nodeId).label;
}

function nodes(count: number): string {
  return count === 1 ? '1 node' : `${count} nodes`;
}

export interface DeleteOutcome {
  /** Wires that would be rewired to what this node was reading. */
  healed: number;
  /** Wires that would be lost, because nothing can stand in their place. */
  stranded: number;
  /** What takes its place, where anything does. */
  into: string | null;
}

/**
 * What removing this node would do to everything wired to it.
 *
 * The count is exact rather than a guess: a wire off the pass-through output
 * always reconnects, since the input it lands on is freed by the removal
 * itself, and the type it wants is the type coming down the wire either way.
 */
export function deleteOutcome(graph: Graph, nodeId: NodeId): DeleteOutcome {
  // A parameter's avatars go with it, so what they fed is what it fed.
  const wires = [
    ...graph.outgoingEdges(nodeId).filter((edge) => !isAvatarLink(graph, edge)),
    ...avatarsOf(graph, nodeId).flatMap((avatar) => graph.outgoingEdges(avatar)),
  ];
  const through = passThroughOf(graph, nodeId);
  const upstream = through === null ? undefined : graph.incomingEdge(nodeId, through.input);

  if (through === null || upstream === undefined) {
    return { healed: 0, stranded: wires.length, into: null };
  }

  const healed = wires.filter((edge) => edge.from.port === through.output).length;
  return { healed, stranded: wires.length - healed, into: nameOf(graph, upstream.from.node) };
}

function describeDelete(outcome: DeleteOutcome): string | undefined {
  const { healed, stranded, into } = outcome;
  if (healed === 0 && stranded === 0) return undefined;
  if (stranded === 0) {
    return `${nodes(healed)} ${healed === 1 ? 'reads' : 'read'} ${into} instead`;
  }
  if (healed === 0) return `${nodes(stranded)} left without an input`;
  return `${healed} rewired to ${into}, ${stranded} left without an input`;
}

/** The kind of thing a node hands on, in the words the badges use. */
function passing(type: DataType): string {
  return typeLabel(type) ?? type;
}

export function nodeMenu(graph: Graph, nodeId: NodeId, state: NodeMenuState): NodeMenuItem[] {
  const node = graph.requireNode(nodeId);
  const schema = graph.schemaOf(nodeId);
  const items: NodeMenuItem[] = [];

  items.push(
    state.editable
      ? { action: 'edit', label: 'Edit' }
      : { action: 'edit', label: 'Edit', refusal: 'Nothing here reopens for editing' },
  );

  const drawable = schema.outputs.some((port) => port.type === 'geometry' || port.type === 'sketch');

  // Looking at the model as it was when this feature was made. Not an edit: the
  // whole history is present after a solve, so this only changes what is drawn.
  const marker = state.rolledBackTo ?? null;
  if (marker === nodeId) {
    items.push({ action: 'return', label: 'Return to now', detail: 'stop looking back' });
  } else if (!drawable) {
    items.push({
      action: 'roll-back',
      label: 'Roll back to here',
      refusal: 'This node makes nothing to look at',
    });
  } else {
    items.push({
      action: 'roll-back',
      label: 'Roll back to here',
      detail: 'the model as it was',
    });
  }
  if (marker !== null && marker !== nodeId) {
    items.push({ action: 'return', label: 'Return to now', detail: `from ${nameOf(graph, marker)}` });
  }

  const avatar = isAvatar(graph, nodeId);
  items.push(
    avatar
      ? { action: 'rename', label: 'Rename', refusal: "An avatar goes by its source's name" }
      : { action: 'rename', label: 'Rename' },
  );
  const root = avatarRoot(graph, nodeId);
  if (root !== null) {
    items.push({
      action: 'avatar',
      label: 'Create avatar',
      detail: `another ${nameOf(graph, root)}, to wire elsewhere`,
    });
    const count = avatarsOf(graph, root).length;
    if (avatar) {
      items.push({ action: 'go-to-source', label: 'Go to source', detail: nameOf(graph, root) });
    } else if (count > 0) {
      items.push({
        action: 'go-to-source',
        label: 'Go to source',
        refusal: `This is it · ${count === 1 ? '1 avatar' : `${count} avatars`}`,
      });
    }
  }
  // What the document says, where it says anything; otherwise what is on
  // screen. The two part company all the time — a hidden node is drawn as a
  // ghost while it is selected — and the entry is about the setting, so
  // offering "Hide" for something already set to be hidden would do nothing.
  const drawn = node.visible ?? state.shown;
  // A plane has nothing to roll back to, but it is drawn, and hiding it is the
  // only way to clear it off the model.
  const hideable = drawable || drawsPlane(graph, nodeId);
  if (!hideable) {
    items.push({ action: 'hide', label: 'Hide', refusal: 'This node makes nothing to draw' });
  } else if (piecesOf(graph, nodeId).size > 0) {
    // What it made is on screen as its pieces, each hidden by itself. Showing
    // the node would force on screen what a later feature has replaced.
    items.push({ action: 'hide', label: 'Hide', refusal: 'Its pieces are hidden and shown, each by itself' });
  } else if (drawn) {
    items.push({ action: 'hide', label: 'Hide' });
  } else {
    items.push({ action: 'show', label: 'Show' });
  }

  // Only worth offering once the answer has been pinned, since that is the only
  // state the automatic rule is not already in.
  if (hideable && node.visible !== undefined && piecesOf(graph, nodeId).size === 0) {
    items.push({ action: 'auto', label: 'Draw automatically', detail: 'as the model decides' });
  }

  const through = passThroughOf(graph, nodeId);
  if (node.suppressed === true) {
    items.push({ action: 'unsuppress', label: 'Unsuppress', detail: 'let the feature act again' });
  } else if (through === null) {
    items.push({
      action: 'suppress',
      label: 'Suppress',
      refusal: 'Nothing passes through this node',
    });
  } else {
    items.push({
      action: 'suppress',
      label: 'Suppress',
      detail: `hands its ${passing(through.type)} on untouched`,
    });
  }

  if (node.pinned === true) {
    items.push({ action: 'unpin', label: 'Unpin', detail: 'let the layout place it' });
  }

  // Export is about what a node made, so it is offered where the node is —
  // here, on the body in the view, and in the Structure panel.
  const bodies = schema.outputs.filter((port) => port.type === 'geometry' && port.echoes === undefined);
  if (bodies.length > 0) {
    const what = bodies.length === 1 ? 'this body' : `its ${bodies.length} bodies`;
    items.push({ action: 'export-stl', label: 'Export STL', detail: `${what}, for printing`, divide: true });
    items.push({ action: 'export-step', label: 'Export STEP', detail: `${what}, for other CAD` });
  }

  items.push(...groupingItems(graph, nodeId, state.picked ?? []));

  const damage = describeDelete(deleteOutcome(graph, nodeId));
  items.push({
    action: 'delete',
    label: 'Delete',
    divide: true,
    ...(damage === undefined ? {} : { detail: damage }),
  });

  // Taking the branch is only a different thing to do when there is a branch.
  const branch = branchOf(graph, nodeId).size;
  if (branch > 1) {
    items.push({
      action: 'delete-branch',
      label: 'Delete branch',
      detail: `${nodes(branch - 1)} after it ${branch === 2 ? 'goes' : 'go'} too`,
    });
  }

  return items;
}

/**
 * Grouping, from a node: gather what is picked, or roll up or let go of the
 * group the node is already in.
 */
function groupingItems(graph: Graph, nodeId: NodeId, picked: readonly NodeId[]): NodeMenuItem[] {
  const items: NodeMenuItem[] = [];
  // What a right-click means to group: the picked nodes if this is one of them,
  // otherwise this node alone — which is not enough, and says so.
  const set = picked.includes(nodeId) ? picked : [nodeId];
  const refusal = canGroup(graph, set);
  items.push(
    refusal === null
      ? { action: 'group', label: 'Group', detail: `${nodes(set.length)} into one box`, divide: true }
      : { action: 'group', label: 'Group', refusal, divide: true },
  );

  const group = graph.groupOf(nodeId);
  if (group !== undefined) {
    const between = betweenNode(graph, new Set(graph.nodesIn(group.id)));
    items.push(
      between === null
        ? { action: 'roll-up', label: 'Roll up group', detail: groupName(graph, group) }
        : {
            action: 'roll-up',
            label: 'Roll up group',
            refusal: `${nameOf(graph, between)} is wired between its nodes`,
          },
    );
    items.push({
      action: 'ungroup',
      label: 'Ungroup',
      detail: `${nodes(graph.nodesIn(group.id).length)} stay as they are`,
    });
    const leaving = canLeaveGroup(graph, nodeId);
    items.push(
      leaving === null
        ? { action: 'leave-group', label: 'Remove from group', detail: `out of ${groupName(graph, group)}` }
        : { action: 'leave-group', label: 'Remove from group', refusal: leaving },
    );
  }
  return items;
}

export type GroupMenuAction = 'expand' | 'roll-up' | 'rename-group' | 'unpin-group' | 'ungroup';

export interface GroupMenuItem extends MenuItem {
  action: GroupMenuAction;
}

/** What a right-click on a group's box or frame offers. */
export function groupMenu(graph: Graph, groupId: GroupId): GroupMenuItem[] {
  const group = graph.requireGroup(groupId);
  const items: GroupMenuItem[] = [];
  const between = betweenNode(graph, new Set(graph.nodesIn(group.id)));
  if (group.collapsed === true && between === null) {
    items.push({ action: 'expand', label: 'Expand', detail: `show its ${nodes(graph.nodesIn(group.id).length)}` });
  } else if (between !== null) {
    items.push({
      action: 'roll-up',
      label: 'Roll up',
      refusal: `${nameOf(graph, between)} is wired between its nodes`,
    });
  } else {
    items.push({ action: 'roll-up', label: 'Roll up', detail: 'into one box' });
  }
  items.push({ action: 'rename-group', label: 'Rename' });
  if (group.pinned === true) {
    items.push({ action: 'unpin-group', label: 'Unpin', detail: 'let the layout place it' });
  }
  items.push({
    action: 'ungroup',
    label: 'Ungroup',
    detail: `${nodes(graph.nodesIn(group.id).length)} stay as they are`,
    divide: true,
  });
  return items;
}
