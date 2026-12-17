import { describe, expect, it } from 'vitest';
import type { GeometryRef, NodeId, PlaneValue, Vec3 } from '../core/types.js';
import type { Shape } from './kernel.js';
import { kernelModel, type KernelModel } from '../testing/model.js';
import { edgeNamesOf, faceLabel, uniqueOf } from './naming.js';

interface Named {
  readonly names: readonly string[];
  readonly centre: Vec3;
  readonly area: number;
}

/** Each face of a body's output with its names, where it is and how big. */
function namedFaces(model: KernelModel, id: NodeId, port = 'solid'): Named[] {
  const value = model.result(id).outputs[port] as GeometryRef;
  const { oc } = model;
  return (value.faceNames ?? []).map(({ face, names }) => {
    const props = new oc.GProp_GProps_1();
    oc.BRepGProp.SurfaceProperties_1(face as Shape, props, false, false);
    const point = props.CentreOfMass();
    const named = { names, centre: { x: point.X(), y: point.Y(), z: point.Z() }, area: props.Mass() as number };
    point.delete();
    props.delete();
    return named;
  });
}

/** How many faces the body really has, each once. */
function faceTotal(model: KernelModel, id: NodeId, port = 'solid'): number {
  const faces = uniqueOf(model.oc, model.shape(id, port), model.oc.TopAbs_ShapeEnum.TopAbs_FACE);
  for (const face of faces) face.delete?.();
  return faces.length;
}

/** The one face carrying this name: there must be exactly one. */
function only(faces: readonly Named[], name: string): Named {
  const found = faces.filter((face) => face.names.includes(name));
  expect(found, `faces named ${name}`).toHaveLength(1);
  return found[0]!;
}

/** The plane of the block's top, for sketching on. */
const TOP: PlaneValue = { kind: 'plane', origin: { x: 0, y: 0, z: 20 }, normal: { x: 0, y: 0, z: 1 }, xAxis: { x: 1, y: 0, z: 0 } };

const allNames = (faces: readonly Named[]): string[] => faces.flatMap((face) => face.names).sort();

/** A rectangle extruded: `w × h × d` from the origin, as `body/solid`. */
async function block(width = 60, height = 40, distance = 20) {
  const model = await kernelModel();
  model.graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width, height } });
  model.graph.addNode('solid.extrude', { id: 'body', inputs: { distance } });
  model.graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
  return model;
}

const BLOCK_NAMES = [
  'end(body,rect:bottom)',
  'side(body,rect:bottom)',
  'side(body,rect:left)',
  'side(body,rect:right)',
  'side(body,rect:top)',
  'start(body,rect:bottom)',
];

describe('an extrusion names every face it makes', () => {
  it('names a side after the edge it was swept from, and the ends after the outline', async () => {
    const model = await block();
    const faces = namedFaces(model, 'body');
    expect(faces).toHaveLength(faceTotal(model, 'body'));
    expect(allNames(faces)).toEqual(BLOCK_NAMES);

    expect(only(faces, 'side(body,rect:bottom)').centre.y).toBeCloseTo(0);
    expect(only(faces, 'side(body,rect:top)').centre.y).toBeCloseTo(40);
    expect(only(faces, 'side(body,rect:left)').centre.x).toBeCloseTo(0);
    expect(only(faces, 'side(body,rect:right)').centre.x).toBeCloseTo(60);
    expect(only(faces, 'start(body,rect:bottom)').centre.z).toBeCloseTo(0);
    expect(only(faces, 'end(body,rect:bottom)').centre.z).toBeCloseTo(20);
  });

  it('keeps every name on the same face when a dimension changes', async () => {
    const model = await block();
    model.graph.setInput('rect', 'width', 90);
    model.graph.setInput('body', 'distance', -15);
    const faces = namedFaces(model, 'body');
    expect(allNames(faces)).toEqual(BLOCK_NAMES);
    expect(only(faces, 'side(body,rect:right)').centre.x).toBeCloseTo(90);
    // Extruded downward, the end is below the start.
    expect(only(faces, 'end(body,rect:bottom)').centre.z).toBeCloseTo(-15);
    expect(only(faces, 'start(body,rect:bottom)').centre.z).toBeCloseTo(0);
  });

  it("names a drawn sketch's faces by its entities' permanent ids, not their places", async () => {
    const model = await kernelModel();
    model.graph.addNode('sketch.constrained', {
      id: 'sk',
      inputs: {
        points: [0, 0, 30, 0, 30, 10, 0, 10],
        entities: [
          ['line', 0, 1],
          ['line', 1, 2],
          ['line', 2, 3],
          ['line', 3, 0],
        ],
        constraints: [],
        dims: [],
        // As if lines 0, 1, 2, 4 and 6 had been drawn and deleted.
        ids: [3, 5, 7, 8],
        nextId: 9,
      },
    });
    model.graph.addNode('solid.extrude', { id: 'ex', inputs: { distance: 5 } });
    model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'ex', port: 'profile' });

    const faces = namedFaces(model, 'ex');
    expect(allNames(faces)).toEqual([
      'end(ex,sk:3)',
      'side(ex,sk:3)',
      'side(ex,sk:5)',
      'side(ex,sk:7)',
      'side(ex,sk:8)',
      'start(ex,sk:3)',
    ]);
    expect(only(faces, 'side(ex,sk:3)').centre.y).toBeCloseTo(0);
    expect(only(faces, 'side(ex,sk:7)').centre.y).toBeCloseTo(10);
  });

  it('gives two identical extrusions of one sketch names of their own', async () => {
    const model = await block();
    model.graph.addNode('solid.extrude', { id: 'twin', inputs: { distance: 20 } });
    model.graph.connect({ node: 'rect', port: 'profile' }, { node: 'twin', port: 'profile' });
    expect(allNames(namedFaces(model, 'twin'))).toEqual(BLOCK_NAMES.map((name) => name.replace('body', 'twin')));
    expect(allNames(namedFaces(model, 'body'))).toEqual(BLOCK_NAMES);
  });

  it('names the twelve edges of a box by the two faces each runs between', async () => {
    const model = await block();
    const value = model.result('body').outputs.solid as GeometryRef;
    const edges = edgeNamesOf(model.oc, model.shape('body'), value.faceNames ?? []);
    const names = edges.map(({ name }) => name);
    for (const { edge } of edges) edge.delete?.();
    expect(names).toHaveLength(12);
    expect(new Set(names).size).toBe(12);
    expect(names).toContain('{end(body,rect:bottom)|side(body,rect:top)}');
    expect(names).toContain('{side(body,rect:left)|side(body,rect:top)}');
  });
});

describe('a combine carries the names of what went into it', () => {
  /** The block with a circle on its top, extruded down through it as `bore`. */
  async function bored(operation: 'Cut' | 'Join') {
    const model = await block();
    model.graph.addNode('sketch.circle', {
      id: 'hole',
      inputs: { plane: TOP, radius: 5, u: 30, v: 20 },
    });
    model.graph.addNode('solid.extrude', {
      id: 'bore',
      inputs: { distance: operation === 'Cut' ? -20 : 10, operation },
    });
    model.graph.connect({ node: 'hole', port: 'profile' }, { node: 'bore', port: 'profile' });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'bore', port: 'target' });
    return model;
  }

  it('keeps the names of the faces a hole is cut through, and names the bore', async () => {
    const model = await bored('Cut');
    expect(model.error('bore')).toBeNull();
    const faces = namedFaces(model, 'bore');
    expect(faces).toHaveLength(faceTotal(model, 'bore'));
    for (const face of faces) expect(face.names.length, JSON.stringify(face)).toBeGreaterThan(0);

    // The top with a hole in it is still the block's end.
    const top = only(faces, 'end(body,rect:bottom)');
    expect(top.area).toBeCloseTo(60 * 40 - Math.PI * 25, 1);
    const wall = only(faces, 'side(bore,hole:rim)');
    expect(wall.area).toBeCloseTo(2 * Math.PI * 5 * 20, 1);
    // The bore's own ends lie in the block's top and bottom and are gone.
    expect(allNames(faces).filter((name) => name.includes('(bore,') && !name.startsWith('side'))).toEqual([]);
  });

  it('names a boss raised on a face, and keeps the face it stands on', async () => {
    const model = await bored('Join');
    const faces = namedFaces(model, 'bore');
    expect(faces).toHaveLength(faceTotal(model, 'bore'));
    expect(only(faces, 'end(bore,hole:rim)').centre.z).toBeCloseTo(30);
    expect(only(faces, 'end(body,rect:bottom)').centre.z).toBeCloseTo(20);
    expect(only(faces, 'side(bore,hole:rim)').area).toBeCloseTo(2 * Math.PI * 5 * 10, 1);
  });

  it('gives a face merged from two flush tops both their names', async () => {
    const model = await block(30, 40, 20);
    model.graph.addNode('sketch.rectangle', { id: 'next', inputs: { width: 30, height: 40, u: 30 } });
    model.graph.addNode('solid.extrude', { id: 'more', inputs: { distance: 20 } });
    model.graph.connect({ node: 'next', port: 'profile' }, { node: 'more', port: 'profile' });
    model.graph.addNode('solid.union', { id: 'both' });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'both', port: 'base' });
    model.graph.connect({ node: 'more', port: 'solid' }, { node: 'both', port: 'tool' });

    const faces = namedFaces(model, 'both', 'result');
    // Two boxes side by side, unified: one box, six faces.
    expect(faces).toHaveLength(6);
    expect(faceTotal(model, 'both', 'result')).toBe(6);
    const top = faces.find((face) => face.centre.z > 19.9)!;
    expect(top.names).toEqual(['end(body,rect:bottom)', 'end(more,next:bottom)']);
    expect(top.area).toBeCloseTo(60 * 40);
    // The faces that touched are inside now, and named nowhere.
    expect(allNames(faces)).not.toContain('side(body,rect:right)');
    expect(allNames(faces)).not.toContain('side(more,next:left)');
  });

  it('leaves no mesh on the faces it traced through a merge', async () => {
    // A mesh made on a face stays on it, and on every body that shares it:
    // the viewport would draw and measure that one instead of its own.
    const model = await block(30, 40, 20);
    model.graph.addNode('sketch.rectangle', { id: 'next', inputs: { width: 30, height: 40, u: 30 } });
    model.graph.addNode('solid.extrude', { id: 'more', inputs: { distance: 20 } });
    model.graph.connect({ node: 'next', port: 'profile' }, { node: 'more', port: 'profile' });
    model.graph.addNode('solid.union', { id: 'both' });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'both', port: 'base' });
    model.graph.connect({ node: 'more', port: 'solid' }, { node: 'both', port: 'tool' });
    expect(namedFaces(model, 'both', 'result')).toHaveLength(6);

    const { oc } = model;
    for (const id of ['body', 'more']) {
      for (const face of uniqueOf(oc, model.shape(id), oc.TopAbs_ShapeEnum.TopAbs_FACE)) {
        const location = new oc.TopLoc_Location_1();
        const mesh = oc.BRep_Tool.Triangulation(oc.TopoDS.Face_1(face), location);
        expect(mesh.IsNull(), `a face of ${id} was meshed`).toBe(true);
        location.delete();
        face.delete?.();
      }
    }
  });

  it('carries names through a union of several tools, one after another', async () => {
    const model = await block();
    for (const [index, u] of [10, 40].entries()) {
      model.graph.addNode('sketch.circle', {
        id: `c${index}`,
        inputs: { plane: TOP, radius: 4, u, v: 20 },
      });
      model.graph.addNode('solid.extrude', { id: `peg${index}`, inputs: { distance: 6 } });
      model.graph.connect({ node: `c${index}`, port: 'profile' }, { node: `peg${index}`, port: 'profile' });
    }
    model.graph.addNode('solid.union', { id: 'all', inputs: { count: 2 } });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'all', port: 'base' });
    model.graph.connect({ node: 'peg0', port: 'solid' }, { node: 'all', port: 'tool' });
    model.graph.connect({ node: 'peg1', port: 'solid' }, { node: 'all', port: 'tool2' });

    const faces = namedFaces(model, 'all', 'result');
    expect(faces).toHaveLength(faceTotal(model, 'all', 'result'));
    expect(only(faces, 'side(peg0,c0:rim)').centre.x).toBeCloseTo(10);
    expect(only(faces, 'side(peg1,c1:rim)').centre.x).toBeCloseTo(40);
    expect(only(faces, 'end(peg1,c1:rim)').centre.z).toBeCloseTo(26);
    expect(only(faces, 'side(body,rect:top)').centre.y).toBeCloseTo(40);
  });
});

describe('a move and a revolve keep or make names', () => {
  it('moves a face with its names', async () => {
    const model = await block();
    model.graph.addNode('solid.move', { id: 'moved', inputs: { dx: 5, dy: 0, dz: 100 } });
    model.graph.connect({ node: 'body', port: 'solid' }, { node: 'moved', port: 'solid' });
    const faces = namedFaces(model, 'moved', 'result');
    expect(allNames(faces)).toEqual(BLOCK_NAMES);
    expect(only(faces, 'end(body,rect:bottom)').centre.z).toBeCloseTo(120);
    expect(only(faces, 'side(body,rect:right)').centre.x).toBeCloseTo(65);
  });

  /** The rectangle x 5…15, y 0…20 beside a line up the Y axis, revolved by `angle`. */
  async function ring(angle: number) {
    const model = await kernelModel();
    model.graph.addNode('sketch.constrained', {
      id: 'sk',
      inputs: {
        points: [5, 0, 15, 0, 15, 20, 5, 20, 0, -5, 0, 30],
        entities: [
          ['line', 0, 1],
          ['line', 1, 2],
          ['line', 2, 3],
          ['line', 3, 0],
          ['line', 4, 5],
        ],
        constraints: [],
        dims: [],
      },
    });
    model.graph.addNode('solid.revolve', { id: 'rev', inputs: { axis: 'Line in sketch', angle } });
    model.graph.connect({ node: 'sk', port: 'profile' }, { node: 'rev', port: 'profile' });
    return model;
  }

  it('names a whole turn by its sides alone, since it has no ends', async () => {
    const model = await ring(360);
    const faces = namedFaces(model, 'rev');
    expect(faces).toHaveLength(faceTotal(model, 'rev'));
    expect(allNames(faces)).toEqual(['side(rev,sk:0)', 'side(rev,sk:1)', 'side(rev,sk:2)', 'side(rev,sk:3)']);
    // The outer wall was swept from the line at x = 15.
    expect(only(faces, 'side(rev,sk:1)').area).toBeCloseTo(2 * Math.PI * 15 * 20, 1);
  });

  it('names the ends of a part turn after the outline', async () => {
    const model = await ring(90);
    const faces = namedFaces(model, 'rev');
    expect(faces).toHaveLength(faceTotal(model, 'rev'));
    expect(allNames(faces)).toEqual([
      'end(rev,sk:0)',
      'side(rev,sk:0)',
      'side(rev,sk:1)',
      'side(rev,sk:2)',
      'side(rev,sk:3)',
      'start(rev,sk:0)',
    ]);
    // The start is the profile where it was drawn, in the XY plane.
    expect(only(faces, 'start(rev,sk:0)').centre.z).toBeCloseTo(0);
    expect(faceLabel(only(faces, 'end(rev,sk:0)').names)).toBe('end(rev,sk:0)');
  });
});
