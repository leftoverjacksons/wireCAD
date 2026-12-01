import type { Graph } from '../core/graph.js';
import type { Boundary, BoundaryPort } from '../core/groups.js';
import { boundaryOf } from '../core/groups.js';
import type { GroupId, NodeGroup, NodeId, PortId } from '../core/types.js';
import { HEADER_HEIGHT, NODE_PADDING, ROW_HEIGHT, portCentreY } from './metrics.js';

/**
 * The shape of a rolled-up group's box: which of its members' ports it shows,
 * on which rows. The layout and the editor both need it, and they had better
 * agree about where a port is.
 */
export interface RollupBox {
  readonly group: NodeGroup;
  readonly boundary: Boundary;
  readonly rows: number;
  readonly height: number;
  inputY(node: NodeId, port: PortId): number;
  outputY(node: NodeId, port: PortId): number;
}

/** How a rolled-up group is named among nodes, in the layout's plan. */
export function unitOfGroup(groupId: GroupId): string {
  return `group:${groupId}`;
}

export function groupOfUnit(unit: string): GroupId | null {
  return unit.startsWith('group:') ? unit.slice('group:'.length) : null;
}

export function rollupBox(graph: Graph, group: NodeGroup): RollupBox {
  const boundary = boundaryOf(graph, group);
  const rows = Math.max(boundary.inputs.length, boundary.outputs.length, 1);
  const rowOf = (ports: readonly BoundaryPort[], node: NodeId, port: PortId): number => {
    const index = ports.findIndex((entry) => entry.node === node && entry.port === port);
    return index < 0 ? 0 : index;
  };
  return {
    group,
    boundary,
    rows,
    height: HEADER_HEIGHT + rows * ROW_HEIGHT + NODE_PADDING,
    inputY: (node, port) => portCentreY(rowOf(boundary.inputs, node, port)),
    outputY: (node, port) => portCentreY(rowOf(boundary.outputs, node, port)),
  };
}
