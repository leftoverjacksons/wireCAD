import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../core/types.js';
import { loadTestKernel } from '../testing/kernel.js';
import { faceFromPoints } from './build.js';
import type { OpenCascadeInstance, Shape } from './kernel.js';

/**
 * What the kernel says about where each face, edge and vertex went.
 *
 * Naming by history (`docs/naming.md`) is built on these answers and nothing
 * else the kernel says, so they are pinned here. A rebuilt kernel that loses a
 * binding, or answers differently, fails in this file before it fails as a
 * reference quietly finding the wrong face. The two tests of what is missing
 * fail the other way: when a rebuilt kernel gains the binding, they say the
 * workaround beside them can go.
 */

const oc: OpenCascadeInstance = await loadTestKernel();

const FACE = () => oc.TopAbs_ShapeEnum.TopAbs_FACE;
const EDGE = () => oc.TopAbs_ShapeEnum.TopAbs_EDGE;
const VERTEX = () => oc.TopAbs_ShapeEnum.TopAbs_VERTEX;

/**
 * Each face, edge or vertex of a shape, once. The explorer visits a shared
 * edge once for every face it bounds — a cube's twelve edges come back as
 * twenty-four — and counting those as different would make every history
 * look wrong.
 */
function all(shape: Shape, kind: unknown): Shape[] {
  const found: Shape[] = [];
  const explorer = new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; explorer.More(); explorer.Next()) {
    const current = explorer.Current();
    if (!found.some((seen) => seen.IsSame(current))) found.push(current);
  }
  explorer.delete();
  return found;
}

/** The kernel's lists have no iterator bound, so they are emptied. */
function drain(list: Shape): Shape[] {
  const items: Shape[] = [];
  while (list.Size() > 0) {
    // The reference First_1 hands back is freed by RemoveFirst.
    items.push(list.First_1().Reversed());
    list.RemoveFirst();
  }
  return items;
}

function box(from: Vec3, to: Vec3): Shape {
  const maker = new oc.BRepPrimAPI_MakeBox_3(
    new oc.gp_Pnt_3(from.x, from.y, from.z),
    new oc.gp_Pnt_3(to.x, to.y, to.z),
  );
  const shape = maker.Shape();
  maker.delete();
  return shape;
}

const cube = (size: number) => box({ x: 0, y: 0, z: 0 }, { x: size, y: size, z: size });

function surface(face: Shape): { centre: Vec3; area: number } {
  const props = new oc.GProp_GProps_1();
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const c = props.CentreOfMass();
  const result = { centre: { x: c.X(), y: c.Y(), z: c.Z() }, area: props.Mass() };
  props.delete();
  return result;
}

/** The one face whose centre is here: how a test points at a face without trusting the kernel's order. */
function faceAt(shape: Shape, at: Vec3): Shape {
  const found = all(shape, FACE()).filter((face) => {
    const { centre } = surface(face);
    return Math.hypot(centre.x - at.x, centre.y - at.y, centre.z - at.z) < 1e-6;
  });
  if (found.length !== 1) throw new Error(`${found.length} faces are centred at that point`);
  return found[0]!;
}

function contains(shape: Shape, part: Shape): boolean {
  return all(shape, part.ShapeType()).some((candidate) => candidate.IsSame(part));
}

/** Each of these, once: what makes a set of generated faces one face per generator. */
function distinct(shapes: readonly Shape[]): boolean {
  return shapes.every((shape, index) => shapes.findIndex((other) => other.IsSame(shape)) === index);
}

describe('the history the kernel reports, which naming is built on', () => {
  it('a union reports the image of a face it trims, and leaves a face it does not touch as itself', () => {
    const a = cube(10);
    const fuse = new oc.BRepAlgoAPI_Fuse_3(a, box({ x: 5, y: 5, z: 5 }, { x: 15, y: 15, z: 15 }));
    const result = fuse.Shape();

    const trimmed = faceAt(a, { x: 10, y: 5, z: 5 });
    const images = drain(fuse.Modified(trimmed));
    expect(images).toHaveLength(1);
    expect(contains(result, images[0]!)).toBe(true);
    // The quarter of it that was inside the other box is gone.
    expect(surface(images[0]!).area).toBeCloseTo(75, 6);

    const untouched = faceAt(a, { x: 0, y: 5, z: 5 });
    expect(fuse.Modified(untouched).Size()).toBe(0);
    expect(fuse.IsDeleted(untouched)).toBe(false);
    expect(contains(result, untouched)).toBe(true);
    fuse.delete();
  });

  it('a cut reports a face it removes as deleted, and the face the tool leaves as the tool face modified', () => {
    const block = cube(10);
    const tool = box({ x: -1, y: -1, z: 8 }, { x: 11, y: 11, z: 11 });
    const cut = new oc.BRepAlgoAPI_Cut_3(block, tool);
    const result = cut.Shape();

    expect(cut.IsDeleted(faceAt(block, { x: 5, y: 5, z: 10 }))).toBe(true);

    // The new top is the tool's underside, trimmed to the block: so a face a
    // cut leaves behind carries the tool's name, not a new one.
    const images = drain(cut.Modified(faceAt(tool, { x: 5, y: 5, z: 8 })));
    expect(images).toHaveLength(1);
    expect(contains(result, images[0]!)).toBe(true);
    expect(surface(images[0]!).centre.z).toBeCloseTo(8, 6);
    cut.delete();
  });

  it('a rotation reports one image for every face, and a later cut traces that image again', () => {
    const block = cube(10);
    const turn = new oc.gp_Trsf_1();
    turn.SetRotation_1(
      new oc.gp_Ax1_2(new oc.gp_Pnt_3(0, 0, 0), new oc.gp_Dir_4(0, 0, 1)),
      0.4,
    );
    const rotate = new oc.BRepBuilderAPI_Transform_2(block, turn, true);
    const rotated = rotate.Shape();

    for (const face of all(block, FACE())) {
      const images = drain(rotate.Modified(face));
      expect(images).toHaveLength(1);
      expect(contains(rotated, images[0]!)).toBe(true);
    }

    const top = drain(rotate.Modified(faceAt(block, { x: 5, y: 5, z: 10 })))[0]!;
    const cut = new oc.BRepAlgoAPI_Cut_3(rotated, box({ x: -2, y: -2, z: 8 }, { x: 3, y: 3, z: 12 }));
    const result = cut.Shape();
    expect(cut.IsDeleted(top)).toBe(false);
    const after = drain(cut.Modified(top));
    expect(after).toHaveLength(1);
    expect(contains(result, after[0]!)).toBe(true);
    cut.delete();
    rotate.delete();
  });

  it('an extrusion makes a side face from each profile edge, a side edge from each vertex, and a cap at each end', () => {
    const profile = faceFromPoints(oc, [
      { x: 0, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 4, y: 3, z: 0 },
      { x: 0, y: 3, z: 0 },
    ]);
    const prism = new oc.BRepPrimAPI_MakePrism_1(profile, new oc.gp_Vec_4(0, 0, 5), false, true);
    const result = prism.Shape();

    const sides = all(profile, EDGE()).map((edge) => {
      const made = drain(prism.Generated(edge));
      expect(made).toHaveLength(1);
      expect(made[0]!.ShapeType()).toBe(FACE());
      expect(contains(result, made[0]!)).toBe(true);
      return made[0]!;
    });
    expect(distinct(sides)).toBe(true);

    for (const vertex of all(profile, VERTEX())) {
      const made = drain(prism.Generated(vertex));
      expect(made).toHaveLength(1);
      expect(made[0]!.ShapeType()).toBe(EDGE());
      expect(contains(result, made[0]!)).toBe(true);
    }

    const start = all(prism.FirstShape_1(), FACE());
    const end = all(prism.LastShape_1(), FACE());
    expect(start).toHaveLength(1);
    expect(end).toHaveLength(1);
    expect(surface(start[0]!).centre.z).toBeCloseTo(0, 6);
    expect(surface(end[0]!).centre.z).toBeCloseTo(5, 6);

    // Four sides and two caps account for every face: nothing is left unnamed.
    const named = [...sides, start[0]!, end[0]!];
    expect(distinct(named)).toBe(true);
    expect(all(result, FACE())).toHaveLength(named.length);
    expect(all(result, FACE()).every((face) => named.some((n) => n.IsSame(face)))).toBe(true);
    prism.delete();
  });

  it('a revolution makes a side face from each profile edge, and a cap at each end of a partial turn', () => {
    const profile = faceFromPoints(oc, [
      { x: 2, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 4, y: 0, z: 3 },
      { x: 2, y: 0, z: 3 },
    ]);
    const axis = new oc.gp_Ax1_2(new oc.gp_Pnt_3(0, 0, 0), new oc.gp_Dir_4(0, 0, 1));
    const revolve = new oc.BRepPrimAPI_MakeRevol_1(profile, axis, Math.PI / 2, false);
    const result = revolve.Shape();

    const sides = all(profile, EDGE()).map((edge) => {
      const made = drain(revolve.Generated(edge));
      expect(made).toHaveLength(1);
      expect(contains(result, made[0]!)).toBe(true);
      return made[0]!;
    });

    const named = [...sides, ...all(revolve.FirstShape_1(), FACE()), ...all(revolve.LastShape_1(), FACE())];
    expect(distinct(named)).toBe(true);
    expect(named).toHaveLength(6);
    expect(all(result, FACE())).toHaveLength(6);
    expect(all(result, FACE()).every((face) => named.some((n) => n.IsSame(face)))).toBe(true);
    revolve.delete();
  });

  it('a whole turn reports nothing made from an edge square to its axis, though the face it made holds the edge', () => {
    // A ring's section: x 2…4, z 0…3, turned about Z. Its top and bottom
    // edges are square to the axis and sweep the flat rings.
    const profile = faceFromPoints(oc, [
      { x: 2, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 4, y: 0, z: 3 },
      { x: 2, y: 0, z: 3 },
    ]);
    const axis = new oc.gp_Ax1_2(new oc.gp_Pnt_3(0, 0, 0), new oc.gp_Dir_4(0, 0, 1));
    const revolve = new oc.BRepPrimAPI_MakeRevol_2(profile, axis, false);
    const result = revolve.Shape();
    expect(all(result, FACE())).toHaveLength(4);

    const reported = all(profile, EDGE()).map((edge) => drain(revolve.Generated(edge)).length);
    // Only the two walls are reported. When a rebuilt kernel reports the
    // rings too, `faceThrough` in naming.ts can go.
    expect(reported.filter((count) => count === 1)).toHaveLength(2);
    expect(reported.filter((count) => count === 0)).toHaveLength(2);

    // The face is there all the same: the bottom ring, centred on the axis.
    expect(surface(faceAt(result, { x: 0, y: 0, z: 0 })).area).toBeCloseTo(Math.PI * (16 - 4));
    revolve.delete();
  });

  it('a fillet makes a rounding from each edge, a blend at each corner where three meet, and trims every face', () => {
    const block = cube(10);
    const fillet = new oc.BRepFilletAPI_MakeFillet(block, oc.ChFi3d_FilletShape.ChFi3d_Rational);
    for (const edge of all(block, EDGE())) fillet.Add_2(1, oc.TopoDS.Edge_1(edge));
    fillet.Build();
    expect(fillet.IsDone()).toBe(true);
    const result = fillet.Shape();

    const named: Shape[] = [];
    for (const edge of all(block, EDGE())) {
      const made = drain(fillet.Generated(edge));
      expect(made).toHaveLength(1);
      named.push(made[0]!);
    }
    for (const vertex of all(block, VERTEX())) {
      const made = drain(fillet.Generated(vertex));
      expect(made).toHaveLength(1);
      named.push(made[0]!);
    }
    for (const face of all(block, FACE())) {
      const images = drain(fillet.Modified(face));
      expect(images).toHaveLength(1);
      named.push(images[0]!);
    }

    // Six trimmed faces, twelve roundings, eight corners: all of them.
    expect(distinct(named)).toBe(true);
    expect(all(result, FACE())).toHaveLength(26);
    expect(all(result, FACE()).every((face) => named.some((n) => n.IsSame(face)))).toBe(true);
    fillet.delete();
  });

  it('a shell makes an inner face from each face it keeps, and reports the face it opens as modified into the rim', () => {
    const block = cube(10);
    const top = faceAt(block, { x: 5, y: 5, z: 10 });
    const removed = new oc.TopTools_ListOfShape_1();
    removed.Append_1(top);
    const shell = new oc.BRepOffsetAPI_MakeThickSolid_1();
    shell.MakeThickSolidByJoin(
      block,
      removed,
      -1,
      1e-3,
      oc.BRepOffset_Mode.BRepOffset_Skin,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc,
      false,
    );
    shell.Build();
    expect(shell.IsDone()).toBe(true);
    const result = shell.Shape();

    const inner: Shape[] = [];
    for (const face of all(block, FACE())) {
      if (face.IsSame(top)) continue;
      // A kept outside face is in the result as itself.
      expect(contains(result, face)).toBe(true);
      const made = drain(shell.Generated(face));
      expect(made).toHaveLength(1);
      expect(contains(result, made[0]!)).toBe(true);
      inner.push(made[0]!);
    }
    expect(distinct(inner)).toBe(true);

    // The opened face is not deleted: what is left of it, the ring a 1 mm wall
    // leaves around a 8 mm opening, is its image. So the rim keeps the name of
    // the face that was opened.
    expect(shell.IsDeleted(top)).toBe(false);
    const rim = drain(shell.Modified(top));
    expect(rim).toHaveLength(1);
    expect(contains(result, rim[0]!)).toBe(true);
    expect(surface(rim[0]!).area).toBeCloseTo(100 - 64, 6);
    expect(all(result, FACE())).toHaveLength(5 + 5 + 1);
    shell.delete();
    removed.delete();
  });

  it('a split reports every piece of a face it divides', () => {
    const block = cube(10);
    const splitter = new oc.BRepAlgoAPI_Splitter_1();
    const objects = new oc.TopTools_ListOfShape_1();
    const tools = new oc.TopTools_ListOfShape_1();
    objects.Append_1(block);
    tools.Append_1(box({ x: -5, y: -5, z: 4 }, { x: 15, y: 15, z: 6 }));
    splitter.SetArguments(objects);
    splitter.SetTools(tools);
    splitter.Build();
    expect(splitter.IsDone()).toBe(true);
    const result = splitter.Shape();

    // Two cuts across a side face leave it in three bands, all called by the
    // one name: the case naming has to tell pieces apart in.
    const pieces = drain(splitter.Modified(faceAt(block, { x: 0, y: 5, z: 5 })));
    expect(pieces).toHaveLength(3);
    expect(pieces.every((piece) => contains(result, piece))).toBe(true);
    expect(pieces.reduce((sum, piece) => sum + surface(piece).area, 0)).toBeCloseTo(100, 6);
    splitter.delete();
    objects.delete();
    tools.delete();
  });

  it('sewing reports where each face it was given went', () => {
    const faces = all(cube(10), FACE());
    const sewing = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
    for (const face of faces) sewing.Add(face);
    sewing.Perform(new oc.Handle_Message_ProgressIndicator_1());
    const result = sewing.SewedShape();

    for (const face of faces) expect(contains(result, sewing.Modified(face))).toBe(true);
    sewing.delete();
  });

  it('removing a face reports it as deleted, and the face it heals as modified', () => {
    const bore = new oc.BRepPrimAPI_MakeCylinder_3(
      new oc.gp_Ax2_3(new oc.gp_Pnt_3(5, 5, -1), new oc.gp_Dir_4(0, 0, 1)),
      2,
      12,
    ).Shape();
    const drill = new oc.BRepAlgoAPI_Cut_3(cube(10), bore);
    const drilled = drill.Shape();
    const wall = all(drilled, FACE()).find((face) => {
      const adaptor = new oc.BRepAdaptor_Surface_2(oc.TopoDS.Face_1(face), true);
      const cylindrical = adaptor.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder;
      adaptor.delete();
      return cylindrical;
    })!;
    const top = faceAt(drilled, { x: 5, y: 5, z: 10 });

    const defeature = new oc.BRepAlgoAPI_Defeaturing();
    defeature.SetShape(drilled);
    defeature.AddFaceToRemove(oc.TopoDS.Face_1(wall));
    defeature.Build();
    const result = defeature.Shape();

    expect(all(result, FACE())).toHaveLength(6);
    expect(defeature.IsDeleted(wall)).toBe(true);
    const healed = drain(defeature.Modified(top));
    expect(healed).toHaveLength(1);
    expect(contains(result, healed[0]!)).toBe(true);
    expect(surface(healed[0]!).area).toBeCloseTo(100, 6);
    defeature.delete();
    drill.delete();
  });

  it('merging faces that share a surface reports no history here, so a merge is traced by containment', () => {
    const fuse = new oc.BRepAlgoAPI_Fuse_3(cube(10), box({ x: 5, y: 0, z: 0 }, { x: 15, y: 10, z: 10 }));
    const fused = fuse.Shape();
    const unify = new oc.ShapeUpgrade_UnifySameDomain_2(fused, true, true, false);
    unify.Build();
    const merged = unify.Shape();

    // When a rebuilt kernel binds these, seams.ts can read the history instead.
    expect(unify.History).toBeUndefined();
    expect(unify.Generated).toBeUndefined();
    expect(unify.Modified).toBeUndefined();

    // The two tops, and the pieces the union cut them into, became one face.
    const tops = all(fused, FACE()).filter((face) => Math.abs(surface(face).centre.z - 10) < 1e-6);
    expect(tops.length).toBeGreaterThan(1);
    const IN = oc.TopAbs_State.TopAbs_IN;
    for (const piece of tops) {
      const { centre } = surface(piece);
      const point = new oc.gp_Pnt_3(centre.x, centre.y, centre.z);
      const vertex = new oc.BRepBuilderAPI_MakeVertex(point).Vertex();
      const holders = all(merged, FACE()).filter((face) => {
        // The classifier projects the point onto the face's surface before it
        // asks, so the top's centre is "inside" the bottom face too. Being on
        // the face has to be asked separately.
        const distance = new oc.BRepExtrema_DistShapeShape_2(
          vertex,
          face,
          oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
          oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
        );
        const on = distance.IsDone() && distance.Value() < 1e-6;
        distance.delete();
        if (!on) return false;
        const classifier = new oc.BRepClass_FaceClassifier_4(oc.TopoDS.Face_1(face), point, 1e-6);
        const inside = classifier.State() === IN;
        classifier.delete();
        return inside;
      });
      expect(holders).toHaveLength(1);
      expect(surface(holders[0]!).area).toBeCloseTo(150, 6);
      point.delete();
    }
    unify.delete();
    fuse.delete();
  });

  it('the map of ancestors cannot be made here, so which faces meet at an edge is found by hash code', () => {
    // When a rebuilt kernel can make it, TopExp.MapShapesAndAncestors does this.
    expect(oc.TopTools_IndexedDataMapOfShapeListOfShape_1).toBeUndefined();

    const block = cube(10);
    const buckets = new Map<number, { edge: Shape; faces: Shape[] }[]>();
    for (const face of all(block, FACE())) {
      for (const edge of all(face, EDGE())) {
        const bucket = buckets.get(edge.HashCode(2147483647)) ?? [];
        buckets.set(edge.HashCode(2147483647), bucket);
        // A hash code says only that two edges might be the same one.
        const entry = bucket.find((seen) => seen.edge.IsSame(edge));
        if (entry === undefined) bucket.push({ edge, faces: [face] });
        else entry.faces.push(face);
      }
    }

    const edges = [...buckets.values()].flat();
    expect(edges).toHaveLength(12);
    expect(edges.every((entry) => entry.faces.length === 2)).toBe(true);
  });
});
