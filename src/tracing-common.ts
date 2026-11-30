import * as THREE from 'three';

/**
 * Frames the view must be still before tracing starts. A drag that pauses for a
 * frame or two should not pay for building the scene's BVH.
 */
export const SETTLE_FRAMES = 4;

/**
 * How much the studio is blurred before it is traced. Its light panels are
 * small and bright, which is what a path tracer converges on slowest: a ray
 * that finds one is far brighter than its neighbours that miss. Blurred, every
 * ray finds some of the light, and the faces lit mainly by the studio lose most
 * of their speckle. The bodies are rough enough that the reflections lose
 * nothing that could be seen.
 */
export const ENVIRONMENT_BLUR = 0.3;

/**
 * The traced scene's lights and studio, relative to the rasteriser's. Tracing
 * adds the light that bounces between faces, which the rasteriser has no model
 * of, and at the same strengths the tops of the bodies ran into the tone
 * mapper's shoulder and went pale. Measured against the rasterised frame.
 */
export const TRACED_EXPOSURE = 0.75;

/** Copies of the rasteriser's directional lights, at the traced strength. */
export function tracedLights(lights: readonly THREE.DirectionalLight[]): THREE.Object3D[] {
  return lights.flatMap((light) => {
    const copy = light.clone();
    copy.intensity = light.intensity * TRACED_EXPOSURE;
    copy.target.position.copy(light.target.position);
    return [copy, copy.target];
  });
}

/**
 * Puts stand-ins for the bodies into a traced scene, in place of the last
 * ones. They share the bodies' geometry and materials rather than copying
 * them: the geometry's groups say which face takes which material, and a
 * highlighted face is a group like any other.
 */
export function replaceStandIns(scene: THREE.Scene, bodies: readonly THREE.Mesh[]): void {
  for (const child of [...scene.children]) {
    if (child instanceof THREE.Mesh) scene.remove(child);
  }
  for (const body of bodies) {
    const stand = new THREE.Mesh(body.geometry, body.material);
    stand.matrixAutoUpdate = false;
    stand.matrix.copy(body.matrixWorld);
    scene.add(stand);
  }
}

/**
 * What decides whether a traced scene is out of date: each body's geometry,
 * its materials, and which faces take which of them.
 */
export function bodiesSignature(bodies: readonly THREE.Mesh[]): string {
  return bodies
    .map((mesh) => {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const groups = mesh.geometry.groups.map((g) => `${g.start}/${g.count}/${g.materialIndex ?? 0}`);
      return `${mesh.geometry.id}:${materials.map((m) => m.uuid).join(',')}:${groups.join(',')}`;
    })
    .join('|');
}

/** What the viewport asks of a tracer, whichever API it runs on. */
export interface Tracer {
  /** Samples per pixel in the traced image on screen, or zero when none is. */
  readonly samples: number;
  /** Set when the tracer cannot run here, so the viewport can fall back. */
  readonly failed: boolean;
  /** Says that the camera has moved since the last frame. */
  cameraMoved(): void;
  /**
   * Traces a little more, if the view has been still long enough, and lays
   * what has been traced so far over the canvas.
   */
  draw(bodies: readonly THREE.Mesh[]): void;
  dispose(): void;
}
