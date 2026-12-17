import { describe, expect, it } from 'vitest';
import type { Draft } from './draw.js';
import { addCircle, addLine, addPoint, addRectangle, removeParts } from './draw.js';
import { decodeSketch, encodeSketch, idsOf, nextIdOf, type Sketch } from './model.js';

function draft(): Draft {
  return { sketch: { points: [], entities: [], constraints: [] }, dimensions: new Map() };
}

/** A sketch written down and read back, as saving and reopening a document does. */
function reopened(sketch: Sketch): Sketch {
  const stored = encodeSketch(sketch);
  return decodeSketch(
    stored.points,
    stored.entities,
    stored.constraints,
    stored.refs,
    stored.ids,
    stored.nextId,
  );
}

describe('permanent entity ids', () => {
  it('stores nothing for a sketch that has never lost an entity, as before ids existed', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 20 }, 0.5);

    const stored = encodeSketch(d.sketch);
    expect(stored.ids).toEqual([]);
    expect(stored.nextId).toBe(0);
    expect(idsOf(d.sketch)).toEqual([0, 1, 2, 3]);
  });

  it('reads a sketch saved before ids existed with each id its index', () => {
    const old = decodeSketch(
      [0, 0, 10, 0, 10, 10],
      [
        ['line', 0, 1],
        ['line', 1, 2],
        ['line', 2, 0],
      ],
      [],
    );
    expect(idsOf(old)).toEqual([0, 1, 2]);
    expect(nextIdOf(old)).toBe(3);
  });

  it('keeps the ids of the entities a delete leaves behind', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 20 }, 0.5);
    // Index 1 goes, so the two after it move down one place each.
    removeParts(d, [1], []);

    expect(d.sketch.entities).toHaveLength(3);
    expect(idsOf(d.sketch)).toEqual([0, 2, 3]);
    expect(idsOf(reopened(d.sketch))).toEqual([0, 2, 3]);
  });

  it('never gives a deleted entity’s id to a new one, even across saving and reopening', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 20 }, 0.5);
    // The last one: by position alone, the next entity would get its id back.
    removeParts(d, [3], []);
    const back: Draft = { sketch: reopened(d.sketch), dimensions: d.dimensions };

    const corner = addPoint(back, { u: 0, v: 0 }, 0.5);
    const far = addPoint(back, { u: 40, v: 20 }, 0.5);
    const index = addLine(back, corner, far)!;
    expect(idsOf(back.sketch)[index]).toBe(4);
    expect(new Set(idsOf(back.sketch)).size).toBe(back.sketch.entities.length);
  });

  it('remembers how far ids have got when every entity has been deleted', () => {
    const d = draft();
    addCircle(d, { u: 0, v: 0 }, 5, 0.5);
    addCircle(d, { u: 20, v: 0 }, 5, 0.5);
    removeParts(d, [0, 1], []);
    const back: Draft = { sketch: reopened(d.sketch), dimensions: d.dimensions };

    const index = addCircle(back, { u: 0, v: 0 }, 5, 0.5);
    expect(idsOf(back.sketch)[index]).toBe(2);
  });

  it('reads back exactly what it wrote, ids and all', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 20 }, 0.5);
    addCircle(d, { u: 20, v: 10 }, 4, 0.5);
    removeParts(d, [0, 2], []);
    expect(reopened(d.sketch)).toEqual(d.sketch);
  });

  it('refuses to save an entity added without an id', () => {
    const d = draft();
    addRectangle(d, { u: 0, v: 0 }, { u: 40, v: 20 }, 0.5);
    removeParts(d, [0], []);
    // Behind the ids' back: by its position it would take id 3, which the
    // fourth edge of the rectangle still has.
    d.sketch.entities.push({ kind: 'line', a: 0, b: 1 });
    expect(() => encodeSketch(d.sketch)).toThrow('4 entities but 3 ids');
  });

  it('refuses stored ids that would give one out twice', () => {
    const three = [
      ['line', 0, 1],
      ['line', 1, 2],
      ['line', 2, 0],
    ];
    const points = [0, 0, 10, 0, 10, 10];
    expect(() => decodeSketch(points, three, [], [], [4, 7], 8)).toThrow('3 entities but 2 ids');
    expect(() => decodeSketch(points, three, [], [], [4, 7, 4], 8)).toThrow('share an id');
    expect(() => decodeSketch(points, three, [], [], [4, 7, 9], 9)).toThrow('already in use');
    expect(idsOf(decodeSketch(points, three, [], [], [4, 7, 9], 10))).toEqual([4, 7, 9]);
  });
});
