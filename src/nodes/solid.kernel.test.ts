import { describe, expect, it } from 'vitest';
import { kernelModel } from '../testing/model.js';
import { buildStarterModel } from '../ui/starter.js';

const BLOCK = 60 * 40 * 20;
/** The starter's bore: radius 8, through all 20 mm of the block. */
const BORE = Math.PI * 8 * 8 * 20;

/** A 60 × 40 × 20 block, and a circle of radius 8 over its middle extruded with `operation`. */
async function blockAndBore(operation: string) {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
  graph.addNode('sketch.circle', { id: 'circ', inputs: { radius: 8, u: 30, v: 20 } });
  graph.addNode('solid.extrude', { id: 'tool', inputs: { distance: 20, operation } });
  graph.connect({ node: 'circ', port: 'profile' }, { node: 'tool', port: 'profile' });
  graph.connect({ node: 'body', port: 'solid' }, { node: 'tool', port: 'target' });
  return model;
}

describe('Extrude, on the real kernel', () => {
  it('makes a block of width × height × distance', async () => {
    const model = await blockAndBore('Cut');
    expect(model.volume('body')).toBeCloseTo(BLOCK, 6);
    expect(model.extent('body')).toEqual({
      min: { x: 0, y: 0, z: 0 },
      max: { x: 60, y: 40, z: 20 },
    });
  });

  it('bores the body it targets when set to Cut', async () => {
    const model = await blockAndBore('Cut');
    expect(model.volume('tool')).toBeCloseTo(BLOCK - BORE, 6);
  });

  it('keeps only the plug when set to Intersect', async () => {
    const model = await blockAndBore('Intersect');
    expect(model.volume('tool')).toBeCloseTo(BORE, 6);
  });

  it('adds nothing twice when set to Join over what it already fills', async () => {
    const model = await blockAndBore('Join');
    expect(model.volume('tool')).toBeCloseTo(BLOCK, 6);
  });

  it('says a Cut needs a target rather than making a body of its own', async () => {
    const model = await kernelModel();
    model.graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
    model.graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20, operation: 'Cut' } });
    model.graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
    expect(model.error('body')).toMatch(/Cut needs a target body/);
  });

  it('extrudes downwards for a negative distance, by the same amount', async () => {
    const model = await blockAndBore('Cut');
    model.graph.setInput('body', 'distance', -20);
    expect(model.volume('body')).toBeCloseTo(BLOCK, 6);
    expect(model.extent('body').min.z).toBeCloseTo(-20, 9);
    expect(model.extent('body').max.z).toBeCloseTo(0, 9);
  });
});

describe('the starter model', () => {
  it('is a bored block in four nodes, every dimension on the node that uses it', async () => {
    const model = await kernelModel();
    buildStarterModel(model.graph);
    const nodes = model.graph.allNodes();
    expect(nodes.map((n) => n.type).sort()).toEqual([
      'sketch.circle',
      'sketch.rectangle',
      'solid.extrude',
      'solid.extrude',
    ]);
    const wiredNumbers = nodes.some((node) =>
      model.graph
        .schemaOf(node.id)
        .inputs.filter((port) => port.type === 'number')
        .some((port) => model.graph.incomingEdge(node.id, port.id) !== undefined),
    );
    expect(wiredNumbers).toBe(false);
  });

  it('solves cleanly to the block less its bore', async () => {
    const model = await kernelModel();
    buildStarterModel(model.graph);
    const nodes = model.graph.allNodes();
    for (const node of nodes) expect(model.error(node.id)).toBeNull();
    const bore = nodes.find((n) => n.label === 'Bore')!;
    expect(model.volume(bore.id)).toBeCloseTo(BLOCK - BORE, 6);
  });
});

describe('a drawn profile', () => {
  /** The 60 × 40 outline as four points, extruded 20. */
  async function drawn() {
    const model = await kernelModel();
    model.graph.addNode('sketch.polygon', {
      id: 'prof',
      inputs: { points: [0, 0, 60, 0, 60, 40, 0, 40] },
    });
    model.graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
    model.graph.connect({ node: 'prof', port: 'profile' }, { node: 'body', port: 'profile' });
    return model;
  }

  it('extrudes as drawn', async () => {
    expect((await drawn()).volume('body')).toBeCloseTo(BLOCK, 6);
  });

  it('moves one corner, and only that one, when its dimension changes', async () => {
    const model = await drawn();
    model.graph.setInput('prof', 'p2u', 80);
    // A trapezoid: one side still 60 long, the other now 80.
    expect(model.volume('body')).toBeCloseTo(((80 + 60) / 2) * 40 * 20, 6);
    expect(model.extent('body').max.y).toBeCloseTo(40, 9);
  });

  it('takes a corner from a wire like any other dimension', async () => {
    const model = await drawn();
    model.graph.addNode('math.number', { id: 'p', inputs: { value: 100 } });
    model.graph.connect({ node: 'p', port: 'result' }, { node: 'prof', port: 'p2u' });
    expect(model.volume('body')).toBeCloseTo(((100 + 60) / 2) * 40 * 20, 6);
  });
});
