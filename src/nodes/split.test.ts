import { describe, expect, it } from 'vitest';
import type { PlaneValue } from '../core/types.js';
import { sortPieces } from './split.js';

/** Z = 8, facing up: what is above it is the front. */
const level: PlaneValue = {
  kind: 'plane',
  origin: { x: 0, y: 0, z: 8 },
  normal: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 },
};

const at = (z: number, volume: number) => ({ volume, centre: { x: 30, y: 20, z } });

describe('sorting the pieces of a split', () => {
  it('puts what is above an upward plane in front, and the rest behind', () => {
    // A 60 x 40 x 20 block cut at Z = 8, measured from the kernel.
    expect(sortPieces([at(4, 19200), at(14, 28800)], level, 48000)).toEqual({
      front: [1],
      back: [0],
    });
  });

  it('keeps several pieces on one side together', () => {
    // A U cut across both legs: two legs above, the base below.
    const pieces = [at(7.5, 8000), at(30, 2000), at(30, 2000)];
    const flat: PlaneValue = { ...level, origin: { x: 0, y: 0, z: 20 } };
    expect(sortPieces(pieces, flat, 12000)).toEqual({ front: [1, 2], back: [0] });
  });

  it('turns over with the plane', () => {
    const down: PlaneValue = { ...level, normal: { x: 0, y: 0, z: -1 } };
    expect(sortPieces([at(4, 19200), at(14, 28800)], down, 48000)).toEqual({
      front: [0],
      back: [1],
    });
  });

  it('refuses a plane that misses the body, rather than handing it on uncut', () => {
    expect(() => sortPieces([at(10, 48000)], level, 48000)).toThrow(/does not cross/);
  });

  it('refuses a cut that lost material on the way', () => {
    expect(() => sortPieces([at(4, 19200), at(14, 20000)], level, 48000)).toThrow(
      /do not add up/,
    );
  });

  it('refuses a piece it cannot place on either side', () => {
    expect(() => sortPieces([at(8, 24000), at(14, 24000)], level, 48000)).toThrow(/on the plane/);
  });

  it('refuses nothing at all', () => {
    expect(() => sortPieces([], level, 48000)).toThrow(/nothing/);
  });
});
