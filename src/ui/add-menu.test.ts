import { describe, expect, it } from 'vitest';
import { addMenu } from './add-menu.js';

describe('the add-node menu', () => {
  it('offers a Number first, saying that naming it makes a parameter', () => {
    const [first] = addMenu();
    expect(first?.action).toBe('math.number');
    expect(first?.detail).toMatch(/parameter/);
  });

  it('offers the arithmetic that reads numbers, and no feature that needs a dialog', () => {
    const actions = addMenu().map((item) => item.action);
    expect(actions).toEqual(expect.arrayContaining(['math.add', 'math.multiply', 'math.divide']));
    expect(actions.every((action) => action.startsWith('math.'))).toBe(true);
  });
});
