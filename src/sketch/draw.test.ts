import { describe, expect, it } from 'vitest';
import type { Draft } from './draw.js';
import { addCircle, addLine, addPoint, addRectangle, removeParts, uniqueName } from './draw.js';
import { dimensionsOf } from './model.js';

function draft(): Draft {
  return { sketch: { points: [], entities: [], constraints: [] }, dimensions: new Map() };
}

describe('drawing', () => {
  it('anchors the first point so the sketch has somewhere to be', () => {
    const d = draft();
    addPoint(d, { u: 5, v: 7 }, 0.5);

    expect(d.sketch.constraints.map((rule) => rule.kind)).toEqual(['lockU', 'lockV']);
    expect(d.dimensions.get('originU')).toBe(5);
    expect(d.dimensions.get('originV')).toBe(7);
  });

  it('reuses a point already under the cursor, so edges join', () => {
    const d = draft();
    const first = addPoint(d, { u: 0, v: 0 }, 0.5);
    const again = addPoint(d, { u: 0.2, v: 0.1 }, 0.5);

    expect(again).toBe(first);
    expect(d.sketch.points).toHaveLength(1);
  });

  it('calls an edge drawn flat horizontal, and one drawn upright vertical', () => {
    const d = draft();
    const a = addPoint(d, { u: 0, v: 0 }, 0.5);
    const b = addPoint(d, { u: 10, v: 0 }, 0.5);
    const c = addPoint(d, { u: 10, v: 8 }, 0.5);
    const diagonal = addPoint(d, { u: 3, v: 4 }, 0.5);

    addLine(d, a, b);
    addLine(d, b, c);
    addLine(d, c, diagonal);

    const drawn = d.sketch.constraints.filter(
      (rule) => rule.kind === 'horizontal' || rule.kind === 'vertical',
    );
    expect(drawn).toEqual([
      { kind: 'horizontal', line: 0 },
      { kind: 'vertical', line: 1 },
    ]);
  });

  it('gives a rectangle four edges and no lengths at all', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 25 }, 0.5);

    expect(d.sketch.entities).toHaveLength(4);
    expect(d.sketch.points).toHaveLength(4);
    expect(dimensionsOf(d.sketch)).toEqual(['originU', 'originV']);
  });

  it('will not draw an edge twice between the same two points', () => {
    const d = draft();
    const a = addPoint(d, { u: 0, v: 0 }, 0.5);
    const b = addPoint(d, { u: 10, v: 0 }, 0.5);

    expect(addLine(d, a, b)).toBe(0);
    expect(addLine(d, b, a)).toBe(0);
    expect(d.sketch.entities).toHaveLength(1);
  });

  it('names each new dimension apart from the ones already there', () => {
    const dimensions = new Map([['length1', 10]]);
    expect(uniqueName(dimensions, 'length')).toBe('length2');
  });
});

describe('removeParts', () => {
  it('renumbers the rules that outlived what was deleted', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 25 }, 0.5);
    const centre = addPoint(d, { u: 60, v: 12 }, 0.5);
    addCircle(d, { u: 60, v: 12 }, 5, 0.5);
    d.sketch.constraints.push({ kind: 'radius', circle: 4, dimension: 'radius1' });
    d.dimensions.set('radius1', 5);

    // Delete the first edge: the rules on the others have to follow them down.
    removeParts(d, [0], []);

    expect(d.sketch.entities).toHaveLength(4);
    const radius = d.sketch.constraints.find((rule) => rule.kind === 'radius');
    expect(radius).toMatchObject({ circle: 3 });
    expect(d.sketch.entities[3]).toMatchObject({ kind: 'circle', centre });
  });

  it('keeps a point an edge still needs', () => {
    const d = draft();
    const a = addPoint(d, { u: 0, v: 0 }, 0.5);
    const b = addPoint(d, { u: 10, v: 0 }, 0.5);
    addLine(d, a, b);

    removeParts(d, [], [a, b]);
    expect(d.sketch.points).toHaveLength(2);
  });

  it('drops the dimensions whose rules have gone', () => {
    const d = draft();
    addCircle(d, { u: 0, v: 0 }, 5, 0.5);
    d.sketch.constraints.push({ kind: 'radius', circle: 0, dimension: 'radius1' });
    d.dimensions.set('radius1', 5);

    removeParts(d, [0], [0]);

    expect(d.sketch.entities).toHaveLength(0);
    expect(d.sketch.points).toHaveLength(0);
    expect([...d.dimensions.keys()]).toEqual([]);
  });

  it('anchors what is left when the anchor itself is deleted', () => {
    const d = draft();
    const a = addPoint(d, { u: 0, v: 0 }, 0.5);
    const b = addPoint(d, { u: 10, v: 0 }, 0.5);
    const c = addPoint(d, { u: 10, v: 10 }, 0.5);
    addLine(d, b, c);

    removeParts(d, [], [a]);

    expect(d.sketch.points).toHaveLength(2);
    expect(d.sketch.constraints.filter((rule) => rule.kind === 'lockU')).toMatchObject([
      { point: 0 },
    ]);
    expect(d.dimensions.get('originU')).toBe(10);
  });
});

describe('a spline end held tangent, when things are deleted', () => {
  const held = (): Draft => ({
    sketch: {
      points: [
        { u: 0, v: 0 },
        { u: 30, v: 0 },
        { u: 20, v: 12 },
        { u: 40, v: 5 },
      ],
      entities: [
        { kind: 'line', a: 0, b: 1 },
        { kind: 'spline', a: 1, b: 0, through: [2] },
        { kind: 'line', a: 1, b: 3 },
      ],
      constraints: [{ kind: 'splineTangent', a: 1, b: 0, point: 1, dimension: 'weight1' }],
    },
    dimensions: new Map([['weight1', 2]]),
  });

  it('goes with the line it held to, taking its weight with it', () => {
    const d = held();
    removeParts(d, [0], []);
    expect(d.sketch.constraints.some((rule) => rule.kind === 'splineTangent')).toBe(false);
    expect(dimensionsOf(d.sketch)).not.toContain('weight1');
    expect(d.dimensions.has('weight1')).toBe(false);
  });

  it('follows its spline and its end when something drawn before them goes', () => {
    const d: Draft = {
      sketch: {
        points: [
          { u: 50, v: 50 },
          { u: 60, v: 50 },
          { u: 0, v: 0 },
          { u: 30, v: 0 },
          { u: 20, v: 12 },
        ],
        entities: [
          { kind: 'line', a: 0, b: 1 },
          { kind: 'line', a: 2, b: 3 },
          { kind: 'spline', a: 3, b: 2, through: [4] },
        ],
        constraints: [{ kind: 'splineTangent', a: 2, b: 1, point: 3, dimension: 'weight1' }],
      },
      dimensions: new Map([['weight1', 2]]),
    };
    removeParts(d, [0], [0, 1]);
    const rule = d.sketch.constraints.find((entry) => entry.kind === 'splineTangent');
    expect(rule).toEqual({ kind: 'splineTangent', a: 1, b: 0, point: 1, dimension: 'weight1' });
    expect(d.dimensions.get('weight1')).toBe(2);
  });
});
