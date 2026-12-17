import { describe, expect, it } from 'vitest';
import { groupArgs } from './args.js';

describe('groupArgs', () => {
  it('keeps the name and every member when no id is given', () => {
    expect(groupArgs(['Parameters', 'a', 'b', 'c'])).toEqual({
      label: 'Parameters',
      members: ['a', 'b', 'c'],
      id: undefined,
      rolled: false,
    });
  });

  it('takes an id and its value out of the words, wherever they stand', () => {
    expect(groupArgs(['--id', 'g', 'Parameters', 'a', 'b'])).toMatchObject({
      label: 'Parameters',
      members: ['a', 'b'],
      id: 'g',
    });
    expect(groupArgs(['Parameters', 'a', '--id', 'g', 'b'])).toMatchObject({
      label: 'Parameters',
      members: ['a', 'b'],
      id: 'g',
    });
  });

  it('reads --rolled as a flag, not a member', () => {
    expect(groupArgs(['Parameters', '--rolled', 'a'])).toEqual({
      label: 'Parameters',
      members: ['a'],
      id: undefined,
      rolled: true,
    });
  });
});
