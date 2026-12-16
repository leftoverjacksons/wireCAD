import { describe, expect, it } from 'vitest';
import { bodiesOf } from '../core/bodies.js';
import { bodyKey } from '../core/body.js';
import { formOf } from '../geometry/forms.js';
import type { Shape } from '../geometry/kernel.js';
import { kernelModel } from '../testing/model.js';
import { turnAngles } from './pattern.js';

type Model = Awaited<ReturnType<typeof kernelModel>>;

/** A cylinder of radius `radius` and height `height`, its axis through (u, v) of the XY plane. */
function pin(model: Model, id: string, radius: number, height: number, u: number, v: number): void {
  model.graph.addNode('sketch.circle', { id: `${id}Circle`, inputs: { radius, u, v } });
  model.graph.addNode('solid.extrude', { id, inputs: { distance: height } });
  model.graph.connect({ node: `${id}Circle`, port: 'profile' }, { node: id, port: 'profile' });
}

/** A block from (u, v, 0), `width` along X, `depth` along Y and `height` up. */
function block(model: Model, id: string, width: number, depth: number, height: number, u = 0, v = 0): void {
  model.graph.addNode('sketch.rectangle', { id: `${id}Rect`, inputs: { width, height: depth, u, v } });
  model.graph.addNode('solid.extrude', { id, inputs: { distance: height } });
  model.graph.connect({ node: `${id}Rect`, port: 'profile' }, { node: id, port: 'profile' });
}

function count(model: Model, shape: Shape, kind: 'FACE' | 'SOLID'): number {
  const { oc } = model;
  const explorer = new oc.TopExp_Explorer_2(
    shape,
    oc.TopAbs_ShapeEnum[`TopAbs_${kind}`],
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  );
  let total = 0;
  while (explorer.More()) {
    total += 1;
    explorer.Next();
  }
  explorer.delete();
  return total;
}

function patternOf(model: Model, id: string, type: string, inputs: Record<string, unknown>, body: string): void {
  model.graph.addNode(type, { id, inputs: inputs as never });
  model.graph.connect({ node: body, port: 'solid' }, { node: id, port: 'body' });
}

describe('Pattern, on the real kernel', () => {
  it('shares a whole turn out among the copies, and spans a part turn end to end', () => {
    expect(turnAngles(4, 360)).toEqual([0, 90, 180, 270]);
    expect(turnAngles(3, 90)).toEqual([0, 45, 90]);
    expect(turnAngles(1, 360)).toEqual([0]);
  });

  it('cuts four holes at the corners of a plate from one pin, two by two', async () => {
    const model = await kernelModel();
    block(model, 'plate', 80, 60, 10);
    pin(model, 'pin', 5, 10, 10, 10);
    patternOf(
      model,
      'holes',
      'solid.pattern',
      { xCount: 2, xSpacing: 60, yCount: 2, ySpacing: 40, operation: 'Cut' },
      'pin',
    );
    model.graph.connect({ node: 'plate', port: 'solid' }, { node: 'holes', port: 'target' });
    expect(model.error('holes')).toBeNull();
    expect(model.volume('holes')).toBeCloseTo(48000 - 4 * Math.PI * 25 * 10, 6);
    expect(model.extent('holes').max.x).toBeCloseTo(80, 9);
    // Six faces of the plate and one wall for each hole.
    expect(count(model, model.shape('holes'), 'FACE')).toBe(10);

    // The plate is carried on, and the pin is gone from the screen with it.
    const entries = bodiesOf(model.graph);
    expect(entries.map((entry) => entry.body)).toEqual([bodyKey('holes', 'result')]);
    expect(entries[0]!.origin).toBe(bodyKey('plate', 'solid'));
  });

  it('makes copies apart as one body of so many solids, without the original drawn twice', async () => {
    const model = await kernelModel();
    pin(model, 'pin', 5, 10, 10, 10);
    patternOf(model, 'pins', 'solid.pattern', { xCount: 3, xSpacing: 20, yCount: 2, ySpacing: -30 }, 'pin');
    expect(model.volume('pins')).toBeCloseTo(6 * Math.PI * 25 * 10, 6);
    expect(count(model, model.shape('pins'), 'SOLID')).toBe(6);
    const extent = model.extent('pins');
    expect(extent.min.x).toBeCloseTo(5, 9);
    expect(extent.max.x).toBeCloseTo(55, 9);
    // A negative spacing goes the other way along the axis.
    expect(extent.min.y).toBeCloseTo(-25, 9);
    expect(extent.max.y).toBeCloseTo(15, 9);
    expect(bodiesOf(model.graph).map((entry) => entry.body)).toEqual([bodyKey('pins', 'result')]);
  });

  it('fuses copies that overlap into one solid, with no seams where they met', async () => {
    const model = await kernelModel();
    block(model, 'cube', 10, 10, 10);
    patternOf(model, 'bar', 'solid.pattern', { xCount: 3, xSpacing: 5, yCount: 1 }, 'cube');
    expect(model.volume('bar')).toBeCloseTo(20 * 10 * 10, 6);
    const shape = model.shape('bar');
    expect(count(model, shape, 'SOLID')).toBe(1);
    expect(count(model, shape, 'FACE')).toBe(6);

    // Copies that only touch are fused too: three cubes end to end are one bar.
    model.graph.setInput('bar', 'xSpacing', 10);
    expect(model.volume('bar')).toBeCloseTo(3000, 6);
    expect(count(model, model.shape('bar'), 'SOLID')).toBe(1);
    expect(count(model, model.shape('bar'), 'FACE')).toBe(6);
  });

  it('follows a plane’s own axes, not the world’s', async () => {
    const model = await kernelModel();
    block(model, 'cube', 10, 10, 10);
    model.graph.addNode('plane.xz', { id: 'xz' });
    patternOf(model, 'column', 'solid.pattern', { xCount: 1, yCount: 3, ySpacing: 20 }, 'cube');
    model.graph.connect({ node: 'xz', port: 'plane' }, { node: 'column', port: 'plane' });
    const extent = model.extent('column');
    expect(model.volume('column')).toBeCloseTo(3000, 6);
    // The XZ plane's second axis is Z, up or down: the copies stack in a column.
    expect(extent.max.z - extent.min.z).toBeCloseTo(50, 9);
    expect(extent.max.x - extent.min.x).toBeCloseTo(10, 9);
    expect(extent.max.y - extent.min.y).toBeCloseTo(10, 9);
  });

  it('cuts a bolt circle of six holes from a disc, about the Z axis', async () => {
    const model = await kernelModel();
    pin(model, 'disc', 30, 5, 0, 0);
    pin(model, 'pin', 3, 5, 20, 0);
    patternOf(model, 'bolts', 'solid.circularpattern', { count: 6, angle: 360, operation: 'Cut' }, 'pin');
    model.graph.connect({ node: 'disc', port: 'solid' }, { node: 'bolts', port: 'target' });
    expect(model.error('bolts')).toBeNull();
    expect(model.volume('bolts')).toBeCloseTo(Math.PI * 900 * 5 - 6 * Math.PI * 9 * 5, 6);
    // The disc's top, bottom and rim, and one wall for each hole.
    expect(count(model, model.shape('bolts'), 'FACE')).toBe(3 + 6);
  });

  it('spans a part turn with a copy at each end', async () => {
    const model = await kernelModel();
    pin(model, 'pin', 3, 5, 20, 0);
    patternOf(model, 'arc', 'solid.circularpattern', { count: 3, angle: 90 }, 'pin');
    expect(model.volume('arc')).toBeCloseTo(3 * Math.PI * 9 * 5, 6);
    const extent = model.extent('arc');
    // At 0°, 45° and 90°: from the pin on +X round to one on +Y.
    expect(extent.max.x).toBeCloseTo(23, 6);
    expect(extent.min.x).toBeCloseTo(-3, 6);
    expect(extent.max.y).toBeCloseTo(23, 6);
    expect(extent.min.y).toBeCloseTo(-3, 6);
  });

  it('turns about the normal of a face’s plane, through the middle of the face', async () => {
    const model = await kernelModel();
    pin(model, 'boss', 10, 5, 50, 0);
    model.graph.addNode('face.plane', { id: 'top', inputs: { nx: 0, ny: 0, nz: 1, rank: 0 } });
    model.graph.connect({ node: 'boss', port: 'solid' }, { node: 'top', port: 'solid' });
    pin(model, 'pin', 2, 5, 60, 0);
    patternOf(model, 'ring', 'solid.circularpattern', { axis: 'Plane normal', count: 4, angle: 360 }, 'pin');
    model.graph.connect({ node: 'top', port: 'plane' }, { node: 'ring', port: 'plane' });
    expect(model.error('ring')).toBeNull();
    const extent = model.extent('ring');
    expect(extent.min.x).toBeCloseTo(38, 6);
    expect(extent.max.x).toBeCloseTo(62, 6);
    expect(extent.min.y).toBeCloseTo(-12, 6);
    expect(extent.max.y).toBeCloseTo(12, 6);
    expect(model.volume('ring')).toBeCloseTo(4 * Math.PI * 4 * 5, 6);
  });

  it('joins a turned pattern to its target as one solid', async () => {
    const model = await kernelModel();
    pin(model, 'hub', 10, 5, 0, 0);
    // A spoke from inside the hub out to 25 along X, 4 wide and 5 high.
    block(model, 'spoke', 20, 4, 5, 5, -2);
    patternOf(model, 'wheel', 'solid.circularpattern', { count: 3, angle: 360, operation: 'Join' }, 'spoke');
    model.graph.connect({ node: 'hub', port: 'solid' }, { node: 'wheel', port: 'target' });
    expect(model.error('wheel')).toBeNull();
    expect(count(model, model.shape('wheel'), 'SOLID')).toBe(1);
    // Each spoke's part outside the hub: 20 × 4 × 5 less the part from x = 5 to the rim.
    const inside = (() => {
      // The area of the strip |y| ≤ 2 inside the circle r = 10, beyond x = 5.
      const steps = 200000;
      let area = 0;
      for (let i = 0; i < steps; i++) {
        const y = -2 + (4 * (i + 0.5)) / steps;
        area += (Math.sqrt(100 - y * y) - 5) * (4 / steps);
      }
      return area * 5;
    })();
    expect(model.volume('wheel')).toBeCloseTo(Math.PI * 100 * 5 + 3 * (400 - inside), 3);
  });

  it('repeats a surface as one surface of so many times the area', async () => {
    const model = await kernelModel();
    block(model, 'cube', 10, 10, 10);
    model.graph.addNode('surface.copyface', { id: 'sheet', inputs: { fx: 0.5, fy: 0.5, fz: 1, area: 100 } });
    model.graph.connect({ node: 'cube', port: 'solid' }, { node: 'sheet', port: 'solid' });
    model.graph.addNode('solid.pattern', { id: 'tiles', inputs: { xCount: 4, xSpacing: 15 } });
    model.graph.connect({ node: 'sheet', port: 'surface' }, { node: 'tiles', port: 'body' });
    expect(formOf(model.oc, model.shape('tiles'))).toBe('sheet');
    expect(model.area('tiles')).toBeCloseTo(400, 6);
  });

  it('leaves a target beside a new body on screen, and refuses what it cannot do', async () => {
    const model = await kernelModel();
    block(model, 'plate', 80, 60, 10);
    pin(model, 'pin', 5, 10, 10, 10);
    patternOf(model, 'holes', 'solid.pattern', { xCount: 2, xSpacing: 60 }, 'pin');
    model.graph.connect({ node: 'plate', port: 'solid' }, { node: 'holes', port: 'target' });
    expect(bodiesOf(model.graph).map((entry) => entry.body)).toContain(bodyKey('plate', 'solid'));

    model.graph.setInput('holes', 'operation', 'Cut');
    model.graph.setInput('holes', 'xSpacing', 0);
    expect(model.error('holes')).toMatch(/X spacing must be non-zero/);
    model.graph.setInput('holes', 'xSpacing', 60);
    model.graph.setInput('holes', 'xCount', 2.5);
    expect(model.error('holes')).toMatch(/whole number/);
  });

  it('refuses a cut with no target, and a surface to cut with', async () => {
    const model = await kernelModel();
    pin(model, 'pin', 5, 10, 10, 10);
    patternOf(model, 'holes', 'solid.pattern', { xCount: 2, xSpacing: 60, operation: 'Cut' }, 'pin');
    expect(model.error('holes')).toMatch(/needs a target body/);

    block(model, 'cube', 10, 10, 10);
    model.graph.addNode('surface.copyface', { id: 'sheet', inputs: { fx: 0.5, fy: 0.5, fz: 1, area: 100 } });
    model.graph.connect({ node: 'cube', port: 'solid' }, { node: 'sheet', port: 'solid' });
    model.graph.addNode('solid.pattern', { id: 'tiles', inputs: { operation: 'Cut' } });
    model.graph.connect({ node: 'sheet', port: 'surface' }, { node: 'tiles', port: 'body' });
    model.graph.connect({ node: 'cube', port: 'solid' }, { node: 'tiles', port: 'target' });
    expect(model.error('tiles')).toMatch(/works on solids, and this is a surface/);
  });
});
