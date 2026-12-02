import { describe, expect, it } from 'vitest';
import { sideOf, type TriangleMesh } from './sides.js';

/**
 * An axis-aligned box as twelve outward-wound triangles: what a solid's mesh
 * looks like to the rule.
 */
function box(min: [number, number, number], max: [number, number, number]): TriangleMesh {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const corners = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  // Each face's corners anticlockwise seen from outside.
  const quads = [
    [0, 3, 2, 1], // bottom, facing -Z
    [4, 5, 6, 7], // top, +Z
    [0, 1, 5, 4], // y0, -Y
    [2, 3, 7, 6], // y1, +Y
    [1, 2, 6, 5], // x1, +X
    [3, 0, 4, 7], // x0, -X
  ];
  const indices = quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]);
  return { positions: corners.flat(), indices };
}

/** A flat sheet at Y = `y`, wound to face +Y or -Y. */
function sheetAtY(y: number, facing: 1 | -1): TriangleMesh {
  const positions = [-100, y, -100, 100, y, -100, 100, y, 100, -100, y, 100];
  // Seen from +Y, 0 → 3 → 2 runs anticlockwise.
  const indices = facing === 1 ? [0, 3, 2, 0, 2, 1] : [0, 1, 2, 0, 2, 3];
  return { positions, indices };
}

describe('which side of a cutting surface a piece lies on', () => {
  it('is the front for a piece on the side the surface faces', () => {
    // The block from Y 20 to 40, cut at Y = 20 by a sheet facing +Y.
    expect(sideOf(box([0, 20, 0], [60, 40, 20]), sheetAtY(20, 1), 0.1)).toBe(1);
  });

  it('is the back for the piece on the other side', () => {
    expect(sideOf(box([0, 0, 0], [60, 20, 20]), sheetAtY(20, 1), 0.1)).toBe(-1);
  });

  it('turns over when the surface does', () => {
    expect(sideOf(box([0, 20, 0], [60, 40, 20]), sheetAtY(20, -1), 0.1)).toBe(-1);
  });

  it('cannot tell for a piece that shares no boundary with the surface', () => {
    expect(sideOf(box([0, 30, 0], [60, 40, 20]), sheetAtY(20, 1), 0.1)).toBe(0);
  });

  it('allows for the two meshes lying a little apart', () => {
    expect(sideOf(box([0, 20.05, 0], [60, 40, 20]), sheetAtY(20, 1), 0.1)).toBe(1);
  });

  it('does not count a face that only meets the surface at an edge', () => {
    // A box whose X = 0 side ends on the sheet's line, standing across it:
    // only its Y = 20 face lies on the sheet, and that decides.
    expect(sideOf(box([-10, 20, -10], [10, 30, 10]), sheetAtY(20, 1), 0.1)).toBe(1);
  });

  it('places an L-shaped piece by the faces it shares, not by its middle', () => {
    // Two boxes making an L in front of the sheet: the corner of the L is
    // empty, and its centre of mass lies outside it.
    const leg = box([0, 20, 0], [10, 60, 20]);
    const foot = box([10, 20, 0], [60, 30, 20]);
    const both: TriangleMesh = {
      positions: [...Array.from(leg.positions), ...Array.from(foot.positions)],
      indices: [...Array.from(leg.indices), ...Array.from(foot.indices).map((i) => i + 8)],
    };
    expect(sideOf(both, sheetAtY(20, 1), 0.1)).toBe(1);
  });
});
