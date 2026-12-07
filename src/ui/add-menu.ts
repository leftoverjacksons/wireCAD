import { mathNodes } from '../nodes/math.js';
import type { NodeSchema } from '../core/types.js';
import type { MenuItem } from './menu.js';

/**
 * What a right-click on the graph's empty background offers: nodes that mean
 * something on their own, placed where the click was.
 *
 * Only these. A sketch, an extrude or a fillet is made by its toolbar dialog,
 * which picks the plane, the profile or the edges it needs; dropped in bare it
 * would be a node with nothing to work on and no way to reopen it. Values are
 * different: a Number is complete the moment it exists, and naming it is what
 * turns it into a parameter with a slider.
 */
// An avatar is not offered: one of nothing stands for nothing. It is made
// from the Number it shows, on that node's menu.
export const addableNodes: readonly NodeSchema[] = mathNodes.filter(
  (schema) => schema.type !== 'math.avatar',
);

const details: Record<string, string> = {
  'math.number': 'Name it to make it a parameter',
};

export function addMenu(nodes: readonly NodeSchema[] = addableNodes): MenuItem[] {
  return nodes.map((schema, index) => {
    const item: MenuItem = { action: schema.type, label: schema.label };
    const detail = details[schema.type];
    if (detail !== undefined) item.detail = detail;
    // The Number stands apart from the arithmetic that reads it.
    if (index === 1) item.divide = true;
    return item;
  });
}
