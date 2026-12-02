/**
 * Which side of a cutting surface a piece of a cut lies on.
 *
 * A plane can answer by a piece's centre of mass: each side of a plane is
 * convex, so the centre of anything wholly on one side is on that side too. A
 * bent surface cannot — the piece on the outside of a bend is L-shaped, and
 * its centre can sit anywhere. What every piece of a cut does have is some of
 * its boundary lying on the surface it was cut by. There, the piece's outward
 * normal points away from the piece, so a piece in front of the surface has it
 * pointing against the surface's normal, and a piece behind with it.
 *
 * Worked on meshes, not on the kernel's surfaces, because triangles are what
 * the program already has for every body, and so the rule can be tested
 * without the kernel. "Front" is the triangles' winding, which is the same
 * front the viewport draws in a surface's front colour.
 */

export interface TriangleMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
}

type V = [number, number, number];

function sub(a: V, b: V): V {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: V, b: V): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: V, b: V): V {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

interface Triangle {
  a: V;
  b: V;
  c: V;
  /** Unit normal, by winding. */
  normal: V;
  area: number;
}

function trianglesOf(mesh: TriangleMesh): Triangle[] {
  const p = mesh.positions;
  const at = (i: number): V => [p[i * 3]!, p[i * 3 + 1]!, p[i * 3 + 2]!];
  const out: Triangle[] = [];
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = at(mesh.indices[i]!);
    const b = at(mesh.indices[i + 1]!);
    const c = at(mesh.indices[i + 2]!);
    const n = cross(sub(b, a), sub(c, a));
    const length = Math.hypot(n[0], n[1], n[2]);
    if (length === 0) continue;
    out.push({ a, b, c, normal: [n[0] / length, n[1] / length, n[2] / length], area: length / 2 });
  }
  return out;
}

/** The squared distance from `p` to the triangle, by its nearest point. */
function distanceSquared(p: V, t: Triangle): number {
  // Ericson, Real-Time Collision Detection, 5.1.5: which region of the
  // triangle the point projects into decides which feature is nearest.
  const { a, b, c } = t;
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  let q: V;
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const bp = sub(p, b);
    const d3 = dot(ab, bp);
    const d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) q = b;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        const v = d1 / (d1 - d3);
        q = [a[0] + ab[0] * v, a[1] + ab[1] * v, a[2] + ab[2] * v];
      } else {
        const cp = sub(p, c);
        const d5 = dot(ab, cp);
        const d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) q = c;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) {
            const w = d2 / (d2 - d6);
            q = [a[0] + ac[0] * w, a[1] + ac[1] * w, a[2] + ac[2] * w];
          } else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
              q = [b[0] + (c[0] - b[0]) * w, b[1] + (c[1] - b[1]) * w, b[2] + (c[2] - b[2]) * w];
            } else {
              const denom = 1 / (va + vb + vc);
              const v = vb * denom;
              const w = vc * denom;
              q = [
                a[0] + ab[0] * v + ac[0] * w,
                a[1] + ab[1] * v + ac[1] * w,
                a[2] + ab[2] * v + ac[2] * w,
              ];
            }
          }
        }
      }
    }
  }
  const d = sub(p, q);
  return dot(d, d);
}

/**
 * Which side of the tool the piece lies on: +1 in front (where the tool's
 * normal points), −1 behind, and 0 when that cannot be told — the piece shares
 * no boundary with the tool, or what it shares points both ways.
 *
 * `tolerance` is how far a piece's triangle may lie from the tool's and still
 * be on it: the two were meshed apart, each within its own deflection of the
 * true surface, so it is at least twice that.
 */
export function sideOf(piece: TriangleMesh, tool: TriangleMesh, tolerance: number): -1 | 0 | 1 {
  const tools = trianglesOf(tool);
  const reach = tolerance * tolerance;
  let vote = 0;
  let matched = 0;

  for (const triangle of trianglesOf(piece)) {
    const centre: V = [
      (triangle.a[0] + triangle.b[0] + triangle.c[0]) / 3,
      (triangle.a[1] + triangle.b[1] + triangle.c[1]) / 3,
      (triangle.a[2] + triangle.b[2] + triangle.c[2]) / 3,
    ];

    let nearest: Triangle | null = null;
    let best = reach;
    for (const candidate of tools) {
      // Cheap first: further from the candidate's plane than the tolerance is
      // further from the triangle too.
      const off = dot(sub(centre, candidate.a), candidate.normal);
      if (off * off > best) continue;
      const d = distanceSquared(centre, candidate);
      if (d <= best) {
        best = d;
        nearest = candidate;
      }
    }
    if (nearest === null) continue;

    const alignment = dot(triangle.normal, nearest.normal);
    // Lying on the tool means facing along it, one way or the other; a
    // triangle crossing it at an angle only touches it at an edge.
    if (Math.abs(alignment) < 0.7) continue;
    vote -= Math.sign(alignment) * triangle.area;
    matched += triangle.area;
  }

  if (matched === 0) return 0;
  const agreement = vote / matched;
  if (agreement > 0.5) return 1;
  if (agreement < -0.5) return -1;
  return 0;
}
