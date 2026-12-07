import { describe, expect, it } from 'vitest';
import { formOf } from './forms.js';
import type { OpenCascadeInstance, Shape } from './kernel.js';
import { thicken } from './thicken.js';
import { kernelModel } from '../testing/model.js';

/**
 * Thickening, straight on the kernel, over sheets of each kind its walls have
 * to be built for: flat, bent at a corner, curved, closed round on itself,
 * and with a hole. Every volume is worked out by hand; each was a wrong solid
 * before the walls were paired by where they lie.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Oc = any;

function volume(oc: Oc, shape: Shape): number {
  const props = new oc.GProp_GProps_1();
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  const v = props.Mass() as number;
  props.delete();
  return v;
}

function extent(oc: Oc, shape: Shape): { min: number[]; max: number[] } {
  const box = new oc.Bnd_Box_1();
  oc.BRepBndLib.Add(shape, box, false);
  const lo = box.CornerMin();
  const hi = box.CornerMax();
  return { min: [lo.X(), lo.Y(), lo.Z()], max: [hi.X(), hi.Y(), hi.Z()] };
}

function sheets(oc: Oc) {
  const p = (x: number, y: number, z: number) => new oc.gp_Pnt_3(x, y, z);
  const up = new oc.gp_Vec_4(0, 0, 10);
  const sweep = (wire: Shape): Shape => new oc.BRepPrimAPI_MakePrism_1(wire, up, false, true).Shape();
  const rectangle = new oc.BRepBuilderAPI_MakePolygon_4(p(0, 0, 0), p(50, 0, 0), p(50, 30, 0), p(0, 30, 0), true).Wire();
  const circle = (x: number, y: number, r: number) =>
    new oc.gp_Circ_2(new oc.gp_Ax2_3(p(x, y, 0), new oc.gp_Dir_4(0, 0, 1)), r);
  const holed = new oc.BRepBuilderAPI_MakeFace_15(rectangle, true);
  const hole = new oc.BRepBuilderAPI_MakeWire_2(new oc.BRepBuilderAPI_MakeEdge_8(circle(25, 15, 5)).Edge()).Wire();
  holed.Add(oc.TopoDS.Wire_1(hole.Reversed()));
  return {
    /** 50 × 30 on XY, facing up. */
    plate: new oc.BRepBuilderAPI_MakeFace_15(rectangle, true).Face() as Shape,
    /** 40 along X then 20 along Y, swept 10 up: faces into its bend. */
    bent: sweep(new oc.BRepBuilderAPI_MakePolygon_3(p(0, 0, 0), p(40, 0, 0), p(40, 20, 0), false).Wire()),
    /** A quarter of a radius-20 cylinder, 10 tall, facing its axis. */
    quarter: sweep(
      new oc.BRepBuilderAPI_MakeWire_2(new oc.BRepBuilderAPI_MakeEdge_9(circle(0, 0, 20), 0, Math.PI / 2).Edge()).Wire(),
    ),
    /** The whole cylinder: a tube, open at both ends, joined to itself at a seam. */
    tube: sweep(new oc.BRepBuilderAPI_MakeWire_2(new oc.BRepBuilderAPI_MakeEdge_8(circle(0, 0, 20)).Edge()).Wire()),
    /** The plate with a radius-5 hole through the middle. */
    holed: holed.Face() as Shape,
  };
}

const annulus = (r1: number, r2: number, fraction: number) => Math.PI * (r2 * r2 - r1 * r1) * fraction * 10;

describe('thickening a sheet', () => {
  it('grows a flat sheet into a slab on the side it faces, behind it, or about it', async () => {
    const { oc } = await kernelModel();
    const { plate } = sheets(oc);
    for (const [from, to, low] of [
      [0, 2, 0],
      [-2, 0, -2],
      [-1, 1, -1],
    ] as const) {
      const solid = thicken(oc as OpenCascadeInstance, plate, from, to);
      expect(formOf(oc, solid)).toBe('solid');
      expect(volume(oc, solid)).toBeCloseTo(50 * 30 * 2, 6);
      const { min, max } = extent(oc, solid);
      expect(min[2]).toBeCloseTo(low, 6);
      expect(max[2]).toBeCloseTo(low + 2, 6);
    }
  });

  it('mitres a bent sheet at its corner', async () => {
    const { oc } = await kernelModel();
    const { bent } = sheets(oc);
    // Inside the bend the walls overlap by a 2 × 2 square; outside, they
    // leave one for the mitre to fill.
    expect(volume(oc, thicken(oc, bent, 0, 2))).toBeCloseTo((40 + 20) * 2 * 10 - 40, 6);
    expect(volume(oc, thicken(oc, bent, -2, 0))).toBeCloseTo((40 + 20) * 2 * 10 + 40, 6);
    expect(volume(oc, thicken(oc, bent, -1, 1))).toBeCloseTo((40 + 20) * 2 * 10, 6);
  });

  it('follows a curved sheet round, thicker outside its curve than in', async () => {
    const { oc } = await kernelModel();
    const { quarter } = sheets(oc);
    expect(volume(oc, thicken(oc, quarter, 0, 2))).toBeCloseTo(annulus(18, 20, 0.25), 6);
    expect(volume(oc, thicken(oc, quarter, -2, 0))).toBeCloseTo(annulus(20, 22, 0.25), 6);
  });

  it('closes a tube into a pipe, across the seam where it meets itself', async () => {
    const { oc } = await kernelModel();
    const { tube } = sheets(oc);
    expect(volume(oc, thicken(oc, tube, 0, 2))).toBeCloseTo(annulus(18, 20, 1), 4);
    expect(volume(oc, thicken(oc, tube, -1, 1))).toBeCloseTo(annulus(19, 21, 1), 4);
  });

  it('walls a hole as well as the outside, each to its own', async () => {
    const { oc } = await kernelModel();
    const { holed } = sheets(oc);
    expect(volume(oc, thicken(oc, holed, 0, 2))).toBeCloseTo((50 * 30 - Math.PI * 25) * 2, 6);
  });

  it('refuses a thickness too great for the curve, rather than making something wrong', async () => {
    const { oc } = await kernelModel();
    const { quarter } = sheets(oc);
    expect(() => thicken(oc, quarter, 0, 25)).toThrow();
  });

  it('refuses no thickness at all', async () => {
    const { oc } = await kernelModel();
    const { plate } = sheets(oc);
    expect(() => thicken(oc, plate, 0, 0)).toThrow(/more than zero/);
  });
});
