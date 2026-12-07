import { describe, expect, it } from 'vitest';
import { bodiesOf } from '../core/bodies.js';
import { bodyKey } from '../core/body.js';
import { formOf } from '../geometry/forms.js';
import { kernelModel } from '../testing/model.js';

/** A 60 × 40 × 20 block on XY, its top face copied off, and that thickened. */
async function thickenedTop(thickness: number, direction: string) {
  const model = await kernelModel();
  const { graph } = model;
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  graph.addNode('surface.copyface', { id: 'top', inputs: { fx: 0.5, fy: 0.5, fz: 1, area: 2400 } });
  graph.connect({ node: 'block', port: 'solid' }, { node: 'top', port: 'solid' });
  graph.addNode('surface.thicken', { id: 'thick', inputs: { thickness, direction } });
  graph.connect({ node: 'top', port: 'surface' }, { node: 'thick', port: 'surface' });
  return model;
}

describe('the Thicken node', () => {
  it('grows a face copied off a block into a plate standing on it', async () => {
    const model = await thickenedTop(3, 'Front');
    expect(formOf(model.oc, model.shape('thick'))).toBe('solid');
    expect(model.volume('thick')).toBeCloseTo(60 * 40 * 3, 6);
    expect(model.extent('thick').min.z).toBeCloseTo(20, 6);
    expect(model.extent('thick').max.z).toBeCloseTo(23, 6);
  });

  it('grows it into the block when asked for the back, and about the face when asked for both', async () => {
    const back = await thickenedTop(3, 'Back');
    expect(back.extent('thick').min.z).toBeCloseTo(17, 6);
    expect(back.extent('thick').max.z).toBeCloseTo(20, 6);
    const both = await thickenedTop(3, 'Both sides');
    expect(both.extent('thick').min.z).toBeCloseTo(18.5, 6);
    expect(both.extent('thick').max.z).toBeCloseTo(21.5, 6);
  });

  it('makes a solid the solid features can work on', async () => {
    const model = await thickenedTop(3, 'Front');
    model.graph.addNode('solid.union', { id: 'joined' });
    model.graph.connect({ node: 'block', port: 'solid' }, { node: 'joined', port: 'base' });
    model.graph.connect({ node: 'thick', port: 'solid' }, { node: 'joined', port: 'tool' });
    expect(model.volume('joined')).toBeCloseTo(60 * 40 * 23, 4);
  });

  it('is the sheet it was made from, carried on, not a body beside it', async () => {
    const model = await thickenedTop(3, 'Front');
    const entries = bodiesOf(model.graph);
    const thick = entries.find((entry) => entry.body === bodyKey('thick', 'solid'));
    expect(thick?.origin).toBe(bodyKey('top', 'surface'));
    expect(entries.some((entry) => entry.body === bodyKey('top', 'surface'))).toBe(false);
  });

  it('leaves the sheet it was given as it was, for whatever else reads it', async () => {
    // Sewing loosens the edges it joins in place, and the sheet is another
    // node's output: sewn directly, the face came back 30 mm tolerant.
    const model = await thickenedTop(3, 'Front');
    model.shape('thick');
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
    model.graph.addNode('surface.thicken', { id: 'again', inputs: { thickness: 1, direction: 'Back' } });
    model.graph.connect({ node: 'top', port: 'surface' }, { node: 'again', port: 'surface' });
    expect(model.volume('again')).toBeCloseTo(60 * 40, 6);
  });

  it('says to copy a face off when handed a solid', async () => {
    const model = await thickenedTop(3, 'Front');
    model.graph.addNode('surface.thicken', { id: 'wrong', inputs: { thickness: 2 } });
    model.graph.connect({ node: 'block', port: 'solid' }, { node: 'wrong', port: 'surface' });
    expect(model.error('wrong')).toMatch(/this is a solid — copy a face off it first/);
  });

  it('refuses no thickness', async () => {
    const model = await thickenedTop(0, 'Front');
    expect(model.error('thick')).toMatch(/more than zero/);
  });
});
