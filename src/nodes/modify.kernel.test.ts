import { describe, expect, it } from 'vitest';
import { expandList, foldList } from '../core/lists.js';
import type { PortRef } from '../core/types.js';
import { edgeRefs, kernelModel } from '../testing/model.js';
import { buildStarterModel } from '../ui/starter.js';

/** A 60 × 40 × 20 block, as `body/solid`. */
async function block() {
  const model = await kernelModel();
  model.graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  model.graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
  model.graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
  return model;
}

/**
 * What rounding the edges of a box removes. Each edge loses (1 − π/4)·r² for
 * every unit of its length; where three meet, the three strips overlap in a
 * cube of side r that really loses only (1 − π/6)·r³, so each corner gives back
 * the difference.
 */
function roundedBox(a: number, b: number, c: number, r: number): number {
  return a * b * c - (4 - Math.PI) * r * r * (a + b + c) + 8 * (2 - (7 * Math.PI) / 12) * r ** 3;
}

describe('Shell, on the real kernel', () => {
  /** The block, filleted all round if `radius` is given, hollowed out through its base. */
  async function shelled(radius: number | null, thickness: number) {
    const model = await block();
    let body: PortRef = { node: 'body', port: 'solid' };
    if (radius !== null) {
      model.graph.addNode('solid.fillet', { id: 'fillet', inputs: { radius } });
      model.graph.connect(body, { node: 'fillet', port: 'solid' });
      body = { node: 'fillet', port: 'result' };
    }
    model.graph.addNode('solid.shell', {
      id: 'shell',
      inputs: { thickness, nx: 0, ny: 0, nz: -1, rank: 0 },
    });
    model.graph.connect(body, { node: 'shell', port: 'solid' });
    return model;
  }

  it('leaves every face it is given open: the base and the front', async () => {
    const model = await shelled(null, 2);
    // The front faces -Y; it is the only face that does, so rank 0.
    model.graph.setInput('shell', 'faces', [0, -1, 0, 0]);
    // Two off each end, two off the back only, two off the top only.
    expect(model.volume('shell')).toBeCloseTo(60 * 40 * 20 - 56 * 38 * 18, 6);
    expect(model.extent('shell')).toEqual(model.extent('body'));
  });

  it('opens several faces on a filleted body too, where the shell is built by hand', async () => {
    const one = await shelled(4, 2);
    const two = await shelled(4, 2);
    two.graph.setInput('shell', 'faces', [0, 0, 1, 0]);
    expect(two.error('shell')).toBeNull();
    // Open top and bottom it is a tube: less wall than the cup, the same outside.
    expect(two.volume('shell')).toBeLessThan(one.volume('shell') - 1000);
    expect(two.extent('shell')).toEqual(one.extent('shell'));
  });

  it('takes its open faces from a Face Selection wired in, the same as from its own', async () => {
    const own = await shelled(null, 2);
    own.graph.setInput('shell', 'faces', [0, -1, 0, 0]);
    const out = await shelled(null, 2);
    expandList(out.graph, 'shell', 'open');
    const selection = out.graph.incomingEdge('shell', 'open')!.from.node;
    out.graph.setInput(selection, 'refs', [0, 0, -1, 0, 0, -1, 0, 0]);
    expect(out.volume('shell')).toBeCloseTo(own.volume('shell'), 9);
    // And folded back, nothing changes.
    expect(foldList(out.graph, 'shell', 'open')).toBe(true);
    expect(out.volume('shell')).toBeCloseTo(own.volume('shell'), 9);
  });

  it('refuses a list of open faces that is not four numbers each', async () => {
    const model = await shelled(null, 2);
    model.graph.setInput('shell', 'faces', [0, -1, 0]);
    expect(model.error('shell')).toMatch(/four numbers each/);
  });

  it('leaves walls of the given thickness round a box opened at the bottom', async () => {
    const model = await shelled(null, 2);
    // Two off each side, two off the top, nothing off the open base.
    expect(model.volume('shell')).toBeCloseTo(60 * 40 * 20 - 56 * 36 * 18, 6);
    expect(model.extent('shell')).toEqual(model.extent('body'));
  });

  // The cases that once took the second implementation, the modelled
  // offset-and-subtract, because the kernel's own join failed on a fillet.
  it.each([
    { radius: 3, thickness: 2 },
    { radius: 5, thickness: 2 },
    { radius: 1.5, thickness: 1 },
  ])('hollows a box filleted at $radius mm to a wall of $thickness mm', async ({ radius, thickness }) => {
    const model = await shelled(radius, thickness);
    expect(model.error('shell')).toBeNull();
    expect(model.volume('fillet')).toBeCloseTo(roundedBox(60, 40, 20, radius), 6);
    // The outside is untouched.
    expect(model.extent('shell')).toEqual(model.extent('fillet'));

    // Spread over the faces that are kept, the material is a wall a little
    // under the thickness asked for: never over it, since an inward offset of
    // a convex body has less area inside than out, and not far under it.
    const open = (60 - 2 * radius) * (40 - 2 * radius);
    const wall = model.volume('shell') / (model.area('fillet') - open);
    expect(wall).toBeLessThan(thickness);
    expect(wall).toBeGreaterThan(thickness * 0.85);
  });

  it.each([
    { radius: 2, thickness: 2 },
    { radius: 1, thickness: 2 },
  ])('refuses a wall of $thickness mm inside fillets of $radius mm, and says why', async ({ radius, thickness }) => {
    const model = await shelled(radius, thickness);
    expect(model.error('shell')).toMatch(/fillet radius must be larger than the wall thickness/);
  });
});

describe('Fillet and Chamfer on chosen edges', () => {
  /** The block with only its four vertical edges chosen, run through `type`. */
  async function verticalEdges(type: 'solid.fillet' | 'solid.chamfer', amount: number) {
    const model = await block();
    const edges = model.edges('body');
    expect(edges).toHaveLength(12);
    const vertical = edges.filter((edge) => Math.abs(edge.direction.z) > 0.9);
    expect(vertical).toHaveLength(4);

    model.graph.addNode('edge.selection', { id: 'sel', inputs: { refs: edgeRefs(vertical) } });
    const port = type === 'solid.fillet' ? 'radius' : 'distance';
    model.graph.addNode(type, { id: 'op', inputs: { [port]: amount } });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'op', port: 'solid' });
    model.graph.connect({ node: 'sel', port: 'edges' }, { node: 'op', port: 'edges' });
    return model;
  }

  /** Four quarter-rounds of radius r, each the length of the vertical edge. */
  const rounded = (a: number, b: number, h: number, r: number) =>
    a * b * h - (4 - Math.PI) * r * r * h;

  it('rounds only the edges chosen', async () => {
    const model = await verticalEdges('solid.fillet', 3);
    expect(model.volume('op')).toBeCloseTo(rounded(60, 40, 20, 3), 6);
  });

  it('rounds the same edges held on the fillet itself, as a dialog now leaves them', async () => {
    const model = await verticalEdges('solid.fillet', 3);
    expect(foldList(model.graph, 'op', 'edges')).toBe(true);
    expect(model.graph.getNode('sel')).toBeUndefined();
    expect(model.volume('op')).toBeCloseTo(rounded(60, 40, 20, 3), 6);
  });

  it('finds the same edges after the block is widened', async () => {
    const model = await verticalEdges('solid.fillet', 3);
    model.graph.setInput('rect', 'width', 80);
    expect(model.volume('op')).toBeCloseTo(rounded(80, 40, 20, 3), 6);
  });

  it('and after it is made taller, which moves every edge midpoint', async () => {
    const model = await verticalEdges('solid.fillet', 3);
    model.graph.setInput('rect', 'width', 80);
    model.graph.setInput('body', 'distance', 50);
    expect(model.volume('op')).toBeCloseTo(rounded(80, 40, 50, 3), 6);
  });

  it('rounds every edge when none are chosen', async () => {
    const model = await block();
    model.graph.addNode('solid.fillet', { id: 'op', inputs: { radius: 3 } });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'op', port: 'solid' });
    expect(model.volume('op')).toBeCloseTo(roundedBox(60, 40, 20, 3), 6);
  });

  it('chamfers the chosen edges, each losing a right triangle over the height', async () => {
    const model = await verticalEdges('solid.chamfer', 3);
    expect(model.volume('op')).toBeCloseTo(60 * 40 * 20 - 4 * ((3 * 3) / 2) * 20, 6);
  });

  it('refuses a chamfer no face can hold, rather than taking the kernel down', async () => {
    const model = await verticalEdges('solid.chamfer', 300);
    expect(model.error('op')).toMatch(/Chamfer.*300 mm/);
  });
});

describe('Move', () => {
  it('shifts the whole chain when added at its end, without changing it', async () => {
    const model = await kernelModel();
    buildStarterModel(model.graph);
    const bore = model.graph.allNodes().find((n) => n.label === 'Bore')!;
    model.graph.addNode('solid.move', { id: 'move', inputs: { dx: 25 } });
    model.graph.connect({ node: bore.id, port: 'solid' }, { node: 'move', port: 'solid' });

    expect(model.volume('move')).toBeCloseTo(model.volume(bore.id), 6);
    const moved = model.extent('move');
    expect(moved.min.x).toBeCloseTo(25, 9);
    expect(moved.max.x).toBeCloseTo(85, 9);
  });

  it('moves the body from under a bore cut after it, which stays where its sketch puts it', async () => {
    const model = await kernelModel();
    buildStarterModel(model.graph);
    const { graph } = model;
    const body = graph.allNodes().find((n) => n.label === 'Body')!;
    const bore = graph.allNodes().find((n) => n.label === 'Bore')!;
    graph.addNode('solid.move', { id: 'move', inputs: { dx: 25 } });
    graph.disconnect(graph.incomingEdge(bore.id, 'target')!.id);
    graph.connect({ node: body.id, port: 'solid' }, { node: 'move', port: 'solid' });
    graph.connect({ node: 'move', port: 'result' }, { node: bore.id, port: 'target' });

    // The bore, radius 8 about x = 30, now sits 5 mm inside the block's edge at
    // x = 25: the circular segment beyond that edge is no longer cut.
    const r = 8;
    const d = 5;
    const outside = r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);
    const cut = (Math.PI * r * r - outside) * 20;
    expect(model.volume(bore.id)).toBeCloseTo(60 * 40 * 20 - cut, 6);
    expect(model.extent(bore.id).min.x).toBeCloseTo(25, 9);
  });
});
