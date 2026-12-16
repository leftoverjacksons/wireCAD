import { describe, expect, it } from 'vitest';
import { evaluateFormula, formulaNames, identifierOf, parseFormula, renameInFormula } from './expression.js';

const value = (text: string, values: Record<string, number> = {}) =>
  evaluateFormula(parseFormula(text), (name) => values[name]);

describe('formulas', () => {
  it('follows the usual precedence, with powers to the right', () => {
    expect(value('1 + 2 * 3')).toBe(7);
    expect(value('(1 + 2) * 3')).toBe(9);
    expect(value('2 ^ 3 ^ 2')).toBe(512);
    expect(value('-2 ^ 2')).toBe(-4);
    expect(value('2 ^ -1')).toBe(0.5);
    expect(value('-3 * -2')).toBe(6);
    expect(value('10 - 4 - 3')).toBe(3);
    expect(value('12 / 4 / 3')).toBe(1);
  });

  it('reads the names it is given', () => {
    expect(value('width + 2*clearance', { width: 94, clearance: 0.2 })).toBeCloseTo(94.4, 12);
  });

  it('takes angles in degrees, as the rest of wireCAD does', () => {
    expect(value('sin(30)')).toBeCloseTo(0.5, 12);
    expect(value('atan2(1, 1)')).toBeCloseTo(45, 12);
    expect(value('2 * pi')).toBeCloseTo(2 * Math.PI, 12);
  });

  it('accepts the symbols a person or a model types for times, minus and divide', () => {
    expect(value('6 × 2 − 3 ÷ 3')).toBe(11);
  });

  it('lists each name once, in the order it first appears, leaving constants out', () => {
    expect(formulaNames('b + a*b + pi + max(a, c)')).toEqual(['b', 'a', 'c']);
    expect(formulaNames('3 +')).toEqual([]);
  });

  it('says what is wrong, and where', () => {
    expect(() => parseFormula('')).toThrow(/empty/);
    expect(() => parseFormula('3 +')).toThrow(/ends too soon/);
    expect(() => parseFormula('(3 + 4')).toThrow(/Expected "\)" at the end/);
    expect(() => parseFormula('3 $ 4')).toThrow(/"\$" at 3/);
    expect(() => parseFormula('3 4')).toThrow(/at 3/);
    expect(() => parseFormula('frob(2)')).toThrow(/no function "frob"/);
    expect(() => parseFormula('sqrt(1, 2)')).toThrow(/sqrt takes 1 value/);
    expect(() => value('width + 1')).toThrow(/Nothing is linked to "width"/);
    expect(() => value('1 / 0')).toThrow(/Division by zero/);
    expect(() => value('sqrt(-1)')).toThrow(/not a finite number/);
  });

  it('cannot reach anything but arithmetic', () => {
    expect(() => parseFormula('constructor.constructor("x")()')).toThrow();
    expect(() => parseFormula('a.b')).toThrow(/"\." at 2/);
    expect(() => parseFormula('globalThis')).not.toThrow();
    expect(() => value('globalThis')).toThrow(/Nothing is linked/);
  });

  it('writes a label as a formula would name it', () => {
    expect(identifierOf('Lid clearance')).toBe('lid_clearance');
    expect(identifierOf('  Wall-thickness (mm) ')).toBe('wall_thickness_mm');
    expect(identifierOf('3D gap')).toBe('_3d_gap');
    expect(identifierOf('!!')).toBe('');
  });

  it('renames a value without touching a function or a longer name that contains it', () => {
    expect(renameInFormula('min(a, ab) + a*2', 'a', 'gap')).toBe('min(gap, ab) + gap*2');
    expect(renameInFormula('max + max(1, 2)', 'max', 'top')).toBe('top + max(1, 2)');
  });
});
