import { describe, expect, it } from 'vitest';
import type { EdgeInfo } from '../geometry/kernel.js';
import {
  edgeNameOf,
  edgeRefCount,
  matchEdgeRef,
  packEdgeRefs,
  pickedEdgeRef,
  readEdgeRefs,
  splitEdgeName,
  unpackEdgeRefs,
} from './edges.js';

const ORIGIN = { x: 0, y: 0, z: 0 };

/** An edge along X at this place in the box, between faces with these names. */
function edge(fraction: { x: number; y: number; z: number }, sides?: [string[], string[]]): EdgeInfo {
  return {
    midpoint: ORIGIN,
    fraction,
    direction: { x: 1, y: 0, z: 0 },
    length: 10,
    start: ORIGIN,
    end: ORIGIN,
    closed: false,
    centre: ORIGIN,
    segmentStart: 0,
    segmentCount: 1,
    ...(sides === undefined ? {} : { sides }),
  };
}

describe('an edge reference by name', () => {
  it('is stored as its name followed by the seven numbers, beside references that have none', () => {
    const named = pickedEdgeRef(edge({ x: 0.5, y: 1, z: 1 }, [['top'], ['back']]));
    const bare = pickedEdgeRef(edge({ x: 0.5, y: 0, z: 1 }));
    const packed = packEdgeRefs([named, bare]);
    expect(packed).toEqual(['{back|top}', 0.5, 1, 1, 1, 0, 0, 10, 0.5, 0, 1, 1, 0, 0, 10]);
    expect(unpackEdgeRefs(packed)).toEqual([named, bare]);
    expect(edgeRefCount(packed)).toBe(2);
  });

  it('refuses a name with too few numbers after it', () => {
    expect(() => readEdgeRefs(['{a|b}', 0.5, 1, 1], 'edges')).toThrow(/seven|7 numbers/);
  });

  it('is named by the first name of each face either side, in order, so either way round reads the same', () => {
    expect(edgeNameOf(edge(ORIGIN, [['top', 'zz'], ['back']]))).toBe('{back|top}');
    expect(edgeNameOf(edge(ORIGIN, [['back'], ['top']]))).toBe('{back|top}');
    expect(edgeNameOf(edge(ORIGIN, [[], ['top']]))).toBeUndefined();
    expect(edgeNameOf(edge(ORIGIN))).toBeUndefined();
  });

  it('splits at the bar between the names, not at one inside them', () => {
    expect(splitEdgeName('{side(a,b:c)|end(x,y:0)}')).toEqual(['side(a,b:c)', 'end(x,y:0)']);
    expect(splitEdgeName('side(a,b)')).toBeNull();
  });

  it('finds its edge by name wherever the edge has gone, and not by where it was', () => {
    const ref = pickedEdgeRef(edge({ x: 0.5, y: 1, z: 1 }, [['top'], ['back']]));
    // The edge it named has moved halfway down the box; another now sits where it was.
    const edges = [edge({ x: 0.5, y: 1, z: 1 }, [['boss top'], ['boss back']]), edge({ x: 0.5, y: 1, z: 0.5 }, [['top'], ['back']])];
    expect(matchEdgeRef(edges, ref)).toEqual({ kind: 'found', index: 1 });
  });

  it('finds a face by any of its names, so a face that gains one in a merge still answers', () => {
    const ref = pickedEdgeRef(edge(ORIGIN, [['top'], ['back']]));
    expect(matchEdgeRef([edge(ORIGIN, [['back'], ['other', 'top']])], ref)).toEqual({ kind: 'found', index: 0 });
  });

  it('is lost when no edge runs between the two faces any more, though one sits where it was', () => {
    const ref = pickedEdgeRef(edge({ x: 0.5, y: 1, z: 1 }, [['top'], ['back']]));
    expect(matchEdgeRef([edge({ x: 0.5, y: 1, z: 1 }, [['top'], ['round']])], ref)).toEqual({ kind: 'lost' });
  });

  it('uses where it was picked only to choose among the edges that share its name', () => {
    const ref = pickedEdgeRef(edge({ x: 0.2, y: 1, z: 1 }, [['top'], ['back']]));
    const pieces = [
      edge({ x: 0.8, y: 1, z: 1 }, [['top'], ['back']]),
      edge({ x: 0.2, y: 1, z: 1 }, [['top'], ['back']]),
    ];
    expect(matchEdgeRef(pieces, ref)).toEqual({ kind: 'found', index: 1 });
    const far = pickedEdgeRef(edge({ x: 0.5, y: 0, z: 0 }, [['top'], ['back']]));
    expect(matchEdgeRef(pieces, far)).toEqual({ kind: 'ambiguous', count: 2 });
  });

  it('falls back to where it was on a body that has no names', () => {
    const ref = pickedEdgeRef(edge({ x: 0.5, y: 1, z: 1 }, [['top'], ['back']]));
    expect(matchEdgeRef([edge({ x: 0.5, y: 0, z: 0 }), edge({ x: 0.5, y: 1, z: 0.95 })], ref)).toEqual({
      kind: 'found',
      index: 1,
    });
  });
});
