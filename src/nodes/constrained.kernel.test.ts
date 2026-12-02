import { describe, expect, it } from 'vitest';
import { kernelModel } from '../testing/model.js';

/** Four sloppy corners, told to be a rectangle of a given width and height. */
const constraints = [
  ['lockU', 0, 'originU'],
  ['lockV', 0, 'originV'],
  ['horizontal', 0],
  ['horizontal', 2],
  ['vertical', 1],
  ['vertical', 3],
  ['horizontalDistance', 0, 1, 'width'],
  ['verticalDistance', 0, 3, 'height'],
];

async function plate() {
  const model = await kernelModel();
  model.graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points: [0.4, -0.3, 52, 1.7, 49, 31, -1.2, 28],
      entities: [
        ['line', 0, 1],
        ['line', 1, 2],
        ['line', 2, 3],
        ['line', 3, 0],
      ],
      constraints,
      dims: ['originU', 0, 'originV', 0, 'width', 50, 'height', 30],
    },
  });
  model.graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 10 } });
  model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'body', port: 'profile' });
  return model;
}

describe('a constrained sketch, on the real kernel', () => {
  it('offers its dimensions as ports, by name', async () => {
    const model = await plate();
    const shown = model.graph
      .schemaOf('sk')
      .inputs.filter((port) => port.hidden !== true)
      .map((port) => port.label);
    expect(shown).toEqual(['Plane', 'Measures from', 'originU', 'originV', 'width', 'height']);
  });

  it('solves sloppy corners to the rectangle its numbers say', async () => {
    const model = await plate();
    expect(model.volume('body')).toBeCloseTo(50 * 30 * 10, 6);
    // Solved numerically, so the corners land within a hair of the numbers.
    const { min, max } = model.extent('body');
    for (const [got, want] of [
      [min.x, 0],
      [min.y, 0],
      [max.x, 50],
      [max.y, 30],
    ] as const) {
      expect(got).toBeCloseTo(want, 6);
    }
  });

  it('follows a dimension when it changes', async () => {
    const model = await plate();
    model.graph.setInput('sk', 'd_width', 120);
    expect(model.volume('body')).toBeCloseTo(120 * 30 * 10, 6);
  });

  it('takes a dimension from a wire', async () => {
    const model = await plate();
    model.graph.addNode('math.number', { id: 'p', inputs: { value: 45 } });
    model.graph.connect({ node: 'p', port: 'result' }, { node: 'sk', port: 'd_height' });
    expect(model.volume('body')).toBeCloseTo(50 * 45 * 10, 6);
  });

  it('refuses constraints that cannot all hold, rather than approximating them', async () => {
    const model = await plate();
    // A diagonal as long as the side it spans cannot be.
    model.graph.setInput('sk', 'constraints', [...constraints, ['distance', 0, 2, 'width']]);
    expect(model.error('sk')).not.toBeNull();
    expect(model.result('body').status).toBe('skipped');
  });
});
