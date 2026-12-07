import { describe, expect, it } from 'vitest';
import { bodiesOf } from '../core/bodies.js';
import { bodyKey } from '../core/body.js';
import { formOf } from '../geometry/forms.js';
import { kernelModel } from '../testing/model.js';
import { stitchPort } from './surface.js';

/** Where each face of a 60 × 40 × 20 block sits, and how big it is. */
const FACES = {
  top: { fx: 0.5, fy: 0.5, fz: 1, area: 2400 },
  bottom: { fx: 0.5, fy: 0.5, fz: 0, area: 2400 },
  front: { fx: 0.5, fy: 0, fz: 0.5, area: 1200 },
  back: { fx: 0.5, fy: 1, fz: 0.5, area: 1200 },
  left: { fx: 0, fy: 0.5, fz: 0.5, area: 800 },
  right: { fx: 1, fy: 0.5, fz: 0.5, area: 800 },
} as const;

type FaceName = keyof typeof FACES;

/** The block, the named faces copied off it, and those wired into a Stitch. */
async function stitched(names: readonly FaceName[], tolerance = 0.01) {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  graph.addNode('surface.stitch', { id: 'stitch', inputs: { tolerance } });
  for (const [at, name] of names.entries()) {
    graph.addNode('surface.copyface', { id: name, inputs: { ...FACES[name] } });
    graph.connect({ node: 'block', port: 'solid' }, { node: name, port: 'solid' });
    graph.connect({ node: name, port: 'surface' }, { node: 'stitch', port: stitchPort(at + 1) });
  }
  return model;
}

const ALL: FaceName[] = ['top', 'bottom', 'front', 'back', 'left', 'right'];

describe('the Stitch node', () => {
  it('sews the six faces of a block back into the block', async () => {
    const model = await stitched(ALL);
    expect(model.error('stitch')).toBeNull();
    expect(formOf(model.oc, model.shape('stitch', 'body'))).toBe('solid');
    expect(model.result('stitch').outputs?.closed).toBe(true);
    expect(model.volume('stitch', 'body')).toBeCloseTo(60 * 40 * 20, 6);
  });

  it('closes a curved side and its two ends into a cylinder', async () => {
    const model = await kernelModel();
    const { graph } = model;
    graph.addNode('sketch.circle', { id: 'circle', inputs: { radius: 10 } });
    graph.addNode('solid.extrude', { id: 'rod', inputs: { distance: 30 } });
    graph.connect({ node: 'circle', port: 'profile' }, { node: 'rod', port: 'profile' });
    graph.addNode('surface.stitch', { id: 'stitch' });
    const faces = [
      { fx: 0.5, fy: 0.5, fz: 1, area: Math.PI * 100 },
      { fx: 0.5, fy: 0.5, fz: 0, area: Math.PI * 100 },
      { fx: 0.5, fy: 0.5, fz: 0.5, area: 2 * Math.PI * 10 * 30 },
    ];
    for (const [at, ref] of faces.entries()) {
      graph.addNode('surface.copyface', { id: `f${at}`, inputs: ref });
      graph.connect({ node: 'rod', port: 'solid' }, { node: `f${at}`, port: 'solid' });
      graph.connect({ node: `f${at}`, port: 'surface' }, { node: 'stitch', port: stitchPort(at + 1) });
    }
    for (const at of [0, 1, 2]) expect(model.error(`f${at}`)).toBeNull();
    expect(model.error('stitch')).toBeNull();
    expect(model.result('stitch').outputs?.closed).toBe(true);
    expect(model.volume('stitch', 'body')).toBeCloseTo(model.volume('rod'), 3);
  });

  it('makes a solid the solid features can work on', async () => {
    const model = await stitched(ALL);
    model.graph.addNode('sketch.rectangle', { id: 'small', inputs: { width: 10, height: 10 } });
    model.graph.addNode('solid.extrude', { id: 'post', inputs: { distance: 30 } });
    model.graph.connect({ node: 'small', port: 'profile' }, { node: 'post', port: 'profile' });
    model.graph.addNode('solid.union', { id: 'joined' });
    model.graph.connect({ node: 'stitch', port: 'body' }, { node: 'joined', port: 'base' });
    model.graph.connect({ node: 'post', port: 'solid' }, { node: 'joined', port: 'tool' });
    expect(model.error('joined')).toBeNull();
    expect(model.volume('joined')).toBeCloseTo(60 * 40 * 20 + 10 * 10 * 10, 4);
  });

  it('hands back an open surface when what it was given does not close', async () => {
    const model = await stitched(['bottom', 'front', 'back', 'left', 'right']);
    expect(model.error('stitch')).toBeNull();
    expect(formOf(model.oc, model.shape('stitch', 'body'))).toBe('sheet');
    expect(model.result('stitch').outputs?.closed).toBe(false);
    expect(model.area('stitch', 'body')).toBeCloseTo(2400 + 2 * 1200 + 2 * 800, 6);
  });

  it('can be thickened once sewn, as one surface rather than five', async () => {
    const model = await stitched(['bottom', 'front', 'back', 'left', 'right']);
    model.graph.addNode('surface.thicken', { id: 'thick', inputs: { thickness: 1, direction: 'Back' } });
    model.graph.connect({ node: 'stitch', port: 'body' }, { node: 'thick', port: 'surface' });
    // The faces of a copied block point out, so Back grows the tray inwards.
    expect(model.error('thick')).toBeNull();
    expect(model.extent('thick').min.z).toBeCloseTo(0, 6);
    expect(model.extent('thick').max.x).toBeCloseTo(60, 6);
  });

  it('refuses surfaces that do not meet, naming how many pieces they make', async () => {
    const model = await stitched(['top', 'bottom']);
    expect(model.error('stitch')).toMatch(/2 separate pieces/);
  });

  it('says what is wrong when handed a solid', async () => {
    const model = await stitched(['top', 'front']);
    model.graph.connect({ node: 'block', port: 'solid' }, { node: 'stitch', port: stitchPort(3) });
    expect(model.error('stitch')).toMatch(/Surface 3 is a solid/);
  });

  it('leaves the surfaces it was given as they were', async () => {
    const model = await stitched(ALL);
    model.shape('stitch', 'body');
    const { oc } = model;
    const edges = new oc.TopExp_Explorer_2(
      model.shape('top'),
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    while (edges.More()) {
      expect(oc.BRep_Tool.Tolerance_2(oc.TopoDS.Edge_1(edges.Current()))).toBeLessThan(1e-6);
      edges.Next();
    }
    edges.delete();
  });

  it('is the first surface carried on, and takes the others off screen', async () => {
    const model = await stitched(ALL);
    const entries = bodiesOf(model.graph);
    expect(entries.find((entry) => entry.body === bodyKey('stitch', 'body'))?.origin).toBe(
      bodyKey('top', 'surface'),
    );
    for (const name of ALL) {
      expect(entries.some((entry) => entry.body === bodyKey(name, 'surface'))).toBe(false);
    }
  });
});
