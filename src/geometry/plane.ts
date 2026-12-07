import type { PlaneValue, Vec3 } from '../core/types.js';

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function scale(v: Vec3, factor: number): Vec3 {
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}

export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function length(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function normalize(v: Vec3): Vec3 {
  const magnitude = length(v);
  if (magnitude === 0) throw new Error('Cannot normalize a zero-length vector');
  return scale(v, 1 / magnitude);
}

/** Any vector not parallel to `v`, for deriving a fallback in-plane axis. */
function anyPerpendicular(v: Vec3): Vec3 {
  return Math.abs(v.x) < 0.9 ? vec3(1, 0, 0) : vec3(0, 1, 0);
}

/** Normalises the normal and forces the x-axis into the plane. */
export function makePlane(origin: Vec3, normal: Vec3, xAxis?: Vec3): PlaneValue {
  const unitNormal = normalize(normal);
  const candidate = xAxis ?? anyPerpendicular(unitNormal);

  const projected = {
    x: candidate.x - unitNormal.x * dot(candidate, unitNormal),
    y: candidate.y - unitNormal.y * dot(candidate, unitNormal),
    z: candidate.z - unitNormal.z * dot(candidate, unitNormal),
  };

  const fallback = anyPerpendicular(unitNormal);
  const inPlane = length(projected) < 1e-9 ? cross(unitNormal, fallback) : projected;

  return { kind: 'plane', origin, normal: unitNormal, xAxis: normalize(inPlane) };
}

export function planeYAxis(plane: PlaneValue): Vec3 {
  return cross(plane.normal, plane.xAxis);
}

/** World position of a point given in the plane's own 2D coordinates. */
export function pointOnPlane(plane: PlaneValue, u: number, v: number): Vec3 {
  const yAxis = planeYAxis(plane);
  return add(plane.origin, add(scale(plane.xAxis, u), scale(yAxis, v)));
}

export function offsetPlane(plane: PlaneValue, distance: number): PlaneValue {
  return {
    kind: 'plane',
    origin: add(plane.origin, scale(plane.normal, distance)),
    normal: plane.normal,
    xAxis: plane.xAxis,
  };
}

export const WORLD_XY = makePlane(vec3(0, 0, 0), vec3(0, 0, 1), vec3(1, 0, 0));
export const WORLD_XZ = makePlane(vec3(0, 0, 0), vec3(0, -1, 0), vec3(1, 0, 0));
export const WORLD_YZ = makePlane(vec3(0, 0, 0), vec3(1, 0, 0), vec3(0, 1, 0));

/**
 * The plane that mirrors `a` onto `b`: the one a Mirror about it takes the
 * first face to the second.
 *
 * Reflecting in a plane with normal m turns a normal n into n − 2(n·m)m, so
 * the reflection taking `a`'s normal to `b`'s has m along `a.normal − b.normal`,
 * and every point on it is as far in front of `a` as it is in front of `b`.
 * That one rule gives what each pair is asked for: halfway between the two
 * opposite faces of a block, and the plane of symmetry of a wedge's two
 * sloping faces rather than the other bisector, which is square to it.
 *
 * Two planes facing the same way have no such reflection — it would turn one
 * over — so they get the plane halfway between them, facing as they do.
 */
export function midPlane(a: PlaneValue, b: PlaneValue): PlaneValue {
  const centre = scale(add(a.origin, b.origin), 0.5);
  const alike = dot(a.normal, b.normal);

  let normal: Vec3;
  let distance: number;
  if (alike > 1 - 1e-9) {
    normal = a.normal;
    distance = (dot(a.normal, a.origin) + dot(a.normal, b.origin)) / 2;
  } else {
    const difference = add(a.normal, scale(b.normal, -1));
    const size = length(difference);
    normal = scale(difference, 1 / size);
    distance = (dot(a.normal, a.origin) - dot(b.normal, b.origin)) / size;
  }

  // The point of it nearest halfway between the two origins: between the two
  // faces' centres when the planes came from faces, so it is drawn there.
  const origin = add(centre, scale(normal, distance - dot(normal, centre)));
  return makePlane(origin, normal, a.xAxis);
}

/** A point's mirror image in a plane. */
export function reflectPoint(plane: PlaneValue, point: Vec3): Vec3 {
  const offset = dot(add(point, scale(plane.origin, -1)), plane.normal);
  return add(point, scale(plane.normal, -2 * offset));
}
