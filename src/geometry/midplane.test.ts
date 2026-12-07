import { describe, expect, it } from 'vitest';
import { Evaluator } from '../core/evaluator.js';
import { Graph } from '../core/graph.js';
import { NodeRegistry } from '../core/registry.js';
import type { PlaneValue, Vec3 } from '../core/types.js';
import { planeNodes } from '../nodes/plane.js';
import { WORLD_XY, dot, makePlane, midPlane, normalize, offsetPlane, reflectPoint, vec3 } from './plane.js';

function closeTo(actual: Vec3, expected: Vec3): void {
  expect(actual.x).toBeCloseTo(expected.x, 9);
  expect(actual.y).toBeCloseTo(expected.y, 9);
  expect(actual.z).toBeCloseTo(expected.z, 9);
}

/** How far a point is in front of a plane. */
function height(plane: PlaneValue, point: Vec3): number {
  return dot(plane.normal, {
    x: point.x - plane.origin.x,
    y: point.y - plane.origin.y,
    z: point.z - plane.origin.z,
  });
}

describe('the plane halfway between two', () => {
  it('lies halfway between the opposite faces of a block, between their centres', () => {
    const top = makePlane(vec3(5, 3, 20), vec3(0, 0, 1));
    const bottom = makePlane(vec3(5, 3, 0), vec3(0, 0, -1));
    const mid = midPlane(top, bottom);
    closeTo(mid.origin, vec3(5, 3, 10));
    expect(Math.abs(mid.normal.z)).toBeCloseTo(1, 9);
  });

  it('mirrors the first plane onto the second, point for point', () => {
    const a = makePlane(vec3(30, 0, 0), vec3(1, 0, 0));
    const b = makePlane(vec3(-10, 4, 7), vec3(-1, 0, 0));
    const mid = midPlane(a, b);
    closeTo(mid.origin, vec3(10, 2, 3.5));
    // A point on the first lands on the second.
    expect(height(b, reflectPoint(mid, vec3(30, 9, -2)))).toBeCloseTo(0, 9);
  });

  it('is the plane of symmetry of a wedge, not the bisector square to it', () => {
    // The two sloping faces of a roof meeting along the Y axis at Z = 10.
    const left = makePlane(vec3(-5, 0, 5), normalize(vec3(-1, 0, 1)));
    const right = makePlane(vec3(5, 0, 5), normalize(vec3(1, 0, 1)));
    const mid = midPlane(left, right);
    expect(Math.abs(mid.normal.x)).toBeCloseTo(1, 9);
    expect(mid.origin.x).toBeCloseTo(0, 9);
    // Each face's own point is mirrored onto the other face.
    expect(height(right, reflectPoint(mid, vec3(-5, 3, 5)))).toBeCloseTo(0, 9);
  });

  it('is halfway between two planes facing the same way, facing as they do', () => {
    const mid = midPlane(WORLD_XY, offsetPlane(WORLD_XY, 12));
    closeTo(mid.origin, vec3(0, 0, 6));
    closeTo(mid.normal, vec3(0, 0, 1));
  });

  it('is evaluated by the Mid Plane node from two plane nodes', () => {
    const registry = new NodeRegistry();
    registry.registerAll(planeNodes);
    const graph = new Graph(registry);
    graph.addNode('plane.xy', { id: 'xy' });
    graph.addNode('plane.offset', { id: 'up', inputs: { distance: 30 } });
    graph.addNode('plane.mid', { id: 'mid' });
    graph.connect({ node: 'xy', port: 'plane' }, { node: 'up', port: 'plane' });
    graph.connect({ node: 'xy', port: 'plane' }, { node: 'mid', port: 'a' });
    graph.connect({ node: 'up', port: 'plane' }, { node: 'mid', port: 'b' });
    const result = new Evaluator(registry).evaluate(graph).results.get('mid');
    const plane = result?.outputs.plane as PlaneValue;
    closeTo(plane.origin, vec3(0, 0, 15));
  });
});
