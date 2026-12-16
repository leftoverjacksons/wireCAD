import type { NodeDefinition } from '../core/types.js';
import { evaluateFormula, formulaNames, parseFormula } from '../core/expression.js';
import { asList, asNumber } from './coerce.js';

function binary(
  type: string,
  label: string,
  apply: (a: number, b: number) => number,
): NodeDefinition {
  return {
    type,
    label,
    category: 'Math',
    inputs: [
      { id: 'a', label: 'A', type: 'number', default: 0 },
      { id: 'b', label: 'B', type: 'number', default: 0 },
    ],
    outputs: [{ id: 'result', label: 'Result', type: 'number' }],
    evaluate(inputs) {
      return { result: apply(asNumber(inputs.a ?? null, 'a'), asNumber(inputs.b ?? null, 'b')) };
    },
  };
}

export const numberNode: NodeDefinition = {
  type: 'math.number',
  label: 'Number',
  category: 'Math',
  inputs: [{ id: 'value', label: 'Value', type: 'number', default: 0 }],
  outputs: [{ id: 'result', label: 'Result', type: 'number' }],
  evaluate(inputs) {
    return { result: asNumber(inputs.value ?? null, 'value') };
  },
};

/**
 * A Number shown again somewhere else in the graph: it reads its parameter
 * through a wire the editor does not draw (`src/core/avatars.ts`), so a value
 * kept in a tidy corner can feed features far away without a wire across the
 * graph. The input has no default: an avatar whose parameter has gone says so
 * rather than quietly handing on zero.
 */
export const avatarNode: NodeDefinition = {
  type: 'math.avatar',
  label: 'Avatar',
  category: 'Math',
  inputs: [{ id: 'value', label: 'Value', type: 'number' }],
  outputs: [{ id: 'result', label: 'Result', type: 'number' }],
  evaluate(inputs) {
    const value = inputs.value ?? null;
    if (value === null) throw new Error('Its parameter is gone');
    return { result: asNumber(value, 'value') };
  },
};

export const addNode = binary('math.add', 'Add', (a, b) => a + b);
export const subtractNode = binary('math.subtract', 'Subtract', (a, b) => a - b);
export const multiplyNode = binary('math.multiply', 'Multiply', (a, b) => a * b);

export const divideNode: NodeDefinition = {
  type: 'math.divide',
  label: 'Divide',
  category: 'Math',
  inputs: [
    { id: 'a', label: 'A', type: 'number', default: 0 },
    { id: 'b', label: 'B', type: 'number', default: 1 },
  ],
  outputs: [{ id: 'result', label: 'Result', type: 'number' }],
  evaluate(inputs) {
    const divisor = asNumber(inputs.b ?? null, 'b');
    if (divisor === 0) throw new Error('Division by zero');
    return { result: asNumber(inputs.a ?? null, 'a') / divisor };
  },
};

export const vectorNode: NodeDefinition = {
  type: 'math.vector',
  label: 'Vector',
  category: 'Math',
  inputs: [
    { id: 'x', label: 'X', type: 'number', default: 0 },
    { id: 'y', label: 'Y', type: 'number', default: 0 },
    { id: 'z', label: 'Z', type: 'number', default: 0 },
  ],
  outputs: [{ id: 'result', label: 'Vector', type: 'vector' }],
  evaluate(inputs) {
    return {
      result: {
        x: asNumber(inputs.x ?? null, 'x'),
        y: asNumber(inputs.y ?? null, 'y'),
        z: asNumber(inputs.z ?? null, 'z'),
      },
    };
  },
};

export const seriesNode: NodeDefinition = {
  type: 'math.series',
  label: 'Series',
  category: 'Math',
  inputs: [
    { id: 'start', label: 'Start', type: 'number', default: 0 },
    { id: 'step', label: 'Step', type: 'number', default: 1 },
    { id: 'count', label: 'Count', type: 'number', default: 10 },
  ],
  outputs: [{ id: 'result', label: 'Series', type: 'list' }],
  evaluate(inputs) {
    const start = asNumber(inputs.start ?? null, 'start');
    const step = asNumber(inputs.step ?? null, 'step');
    const count = asNumber(inputs.count ?? null, 'count');
    if (!Number.isInteger(count) || count < 0) {
      throw new Error(`Count must be a non-negative integer, got ${count}`);
    }
    return { result: Array.from({ length: count }, (_, i) => start + i * step) };
  },
};

export const sumNode: NodeDefinition = {
  type: 'math.sum',
  label: 'Sum',
  category: 'Math',
  inputs: [{ id: 'values', label: 'Values', type: 'list', default: [] }],
  outputs: [{ id: 'result', label: 'Result', type: 'number' }],
  evaluate(inputs) {
    const values = asList(inputs.values ?? null, 'values');
    let total = 0;
    for (const value of values) total += asNumber(value, 'values');
    return { result: total };
  },
};

/**
 * One formula over named numbers (`src/core/expression.ts`), one number out.
 *
 * Each name in the formula is a port, grown from the formula, so the
 * dependency is an edge like any other: what drives the result is drawn, not
 * hidden in a feature's field. A name that is a parameter is linked for you,
 * by an avatar beside the node (`src/core/formulas.ts`); any other is an open
 * port, for anything that puts out a number.
 */
export const expressionNode: NodeDefinition = {
  type: 'math.expression',
  label: 'Expression',
  category: 'Math',
  inputs: [{ id: 'formula', label: 'Formula', type: 'string', default: '' }],
  outputs: [{ id: 'result', label: 'Result', type: 'number' }],
  expand(inputs) {
    const formula = typeof inputs.formula === 'string' ? inputs.formula : '';
    // No default: a name with nothing behind it is reported, not read as zero.
    return { inputs: formulaNames(formula).filter((name) => name !== 'formula').map((name) => ({ id: name, label: name, type: 'number' as const })) };
  },
  evaluate(inputs) {
    const formula = typeof inputs.formula === 'string' ? inputs.formula : '';
    const expr = parseFormula(formula);
    // The formula itself is held on a port of that name.
    if (formulaNames(formula).includes('formula')) throw new Error('"formula" cannot be used as a name');
    const result = evaluateFormula(expr, (name) => {
      const value = inputs[name];
      return value === undefined || value === null ? undefined : asNumber(value, name);
    });
    return { result };
  },
};

export const mathNodes: readonly NodeDefinition[] = [
  numberNode,
  avatarNode,
  expressionNode,
  addNode,
  subtractNode,
  multiplyNode,
  divideNode,
  vectorNode,
  seriesNode,
  sumNode,
];
