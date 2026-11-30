import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { DenoiseMaterial, WebGLPathTracer } from 'three-gpu-pathtracer';
import { tracedStudio } from './traced-studio.js';

/**
 * Frames the view must be still before tracing starts. A drag that pauses for a
 * frame or two should not pay for building the scene's BVH.
 */
const SETTLE_FRAMES = 4;
/**
 * Samples per pixel at which tracing stops. The image has stopped visibly
 * changing well before this, and a view left alone should not keep the GPU busy
 * for nothing.
 */
const MAX_SAMPLES = 128;
/**
 * The traced image is faded in as samples accumulate and is fully opaque at
 * this many. The first few samples are noisy, and the rasterised frame under
 * them is the better picture until they are not.
 */
const OPAQUE_AT = 10;
/**
 * How much the studio is blurred before it is traced. Its light panels are
 * small and bright, which is what a path tracer converges on slowest: a ray
 * that finds one is far brighter than its neighbours that miss. Blurred, every
 * ray finds some of the light, and the faces lit mainly by the studio lose most
 * of their speckle. The bodies are rough enough that the reflections lose
 * nothing that could be seen.
 */
const ENVIRONMENT_BLUR = 0.3;
/**
 * The traced scene's lights and studio, relative to the rasteriser's. Tracing
 * adds the light that bounces between faces, which the rasteriser has no model
 * of, and at the same strengths the tops of the bodies ran into the tone
 * mapper's shoulder and went pale. Measured against the rasterised frame.
 */
const TRACED_EXPOSURE = 0.75;
/**
 * How different two neighbouring pixels may be, in linear light, and still be
 * smoothed together. The noise left at the sample limit is larger than the
 * filter's default allows for, while the step between two faces is larger
 * again.
 */
const DENOISE_THRESHOLD = 0.3;

/**
 * Path-traced bodies, laid over the rasterised ones while the view is still.
 *
 * The bodies are traced on their own, on a transparent background, so the
 * gradient, the grid and every overlay stay what the rasteriser draws: the
 * traced image replaces the bodies' pixels and nothing else. The rasterised
 * bodies are still drawn underneath, for their depth, which the overlays are
 * tested against, and as the picture shown until the samples catch up.
 *
 * Each frame traces one tile of a sample, not a whole one, so a frame costs a
 * fraction of a sample and the interface stays responsive while it converges.
 */
export class PathTracing {
  private tracer: WebGLPathTracer | null = null;
  /** What is traced: stand-ins for the bodies, sharing their geometry and materials. */
  private readonly scene = new THREE.Scene();
  private readonly quad: FullScreenQuad;
  /**
   * Lays the traced image over the canvas through an edge-preserving smoothing
   * filter, which takes out the speckle that remains after the samples run out
   * without blurring across a face's edge.
   */
  private readonly composite: DenoiseMaterial;
  private readonly studio: THREE.Texture;
  private bodiesKey = '';
  private sceneStale = true;
  private cameraStale = true;
  private stillFrames = 0;
  /** Whether the last frame laid a traced image over the bodies. */
  private showing = false;
  /** Set once the tracer has failed, so it is not rebuilt every frame. */
  private broken = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly camera: THREE.OrthographicCamera,
    /** The same lights the rasteriser has, bar the hemisphere, which tracing has no model of. */
    lights: readonly THREE.DirectionalLight[],
    /** The rasteriser's studio, as the PMREM it lights the bodies with. */
    studio: THREE.Texture,
    environmentIntensity: number,
  ) {
    for (const light of lights) {
      const copy = light.clone();
      copy.intensity = light.intensity * TRACED_EXPOSURE;
      copy.target.position.copy(light.target.position);
      this.scene.add(copy, copy.target);
    }
    this.studio = studio;
    this.scene.environmentIntensity = environmentIntensity * TRACED_EXPOSURE;
    this.scene.background = null;

    this.composite = new DenoiseMaterial({
      threshold: DENOISE_THRESHOLD,
      transparent: true,
      blending: THREE.NormalBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.composite);
  }

  /** Samples per pixel in the traced image on screen, or zero when none is. */
  get samples(): number {
    return this.showing ? (this.tracer?.samples ?? 0) : 0;
  }

  /** Says that the camera has moved since the last frame. */
  cameraMoved(): void {
    this.cameraStale = true;
    this.stillFrames = 0;
  }

  /**
   * Traces a little more of the bodies, if the view has been still long enough,
   * and lays what has been traced so far over the canvas.
   */
  draw(bodies: readonly THREE.Mesh[]): void {
    const key = signature(bodies);
    if (key !== this.bodiesKey) {
      this.bodiesKey = key;
      this.sceneStale = true;
      this.stillFrames = 0;
    }

    this.stillFrames += 1;
    this.showing = false;
    if (this.broken || bodies.length === 0 || this.stillFrames <= SETTLE_FRAMES) return;

    let tracer: WebGLPathTracer;
    try {
      tracer = this.ensureTracer();
      if (this.sceneStale) {
        this.rebuild(bodies);
        tracer.setScene(this.scene, this.camera);
        this.sceneStale = false;
        this.cameraStale = false;
      } else if (this.cameraStale) {
        tracer.updateCamera();
        this.cameraStale = false;
      }
      if (tracer.samples < MAX_SAMPLES) tracer.renderSample();
    } catch (error) {
      // Once, not every frame: a tracer that cannot be built here will not be
      // built on the next try either, and each try allocates a new one. With
      // three 0.187 that ran the page out of memory in under a minute.
      console.error('path tracing failed; the rasterised view carries on', error);
      this.broken = true;
      this.renderer.setRenderTarget(null);
      return;
    }

    const opacity = Math.min(tracer.samples / OPAQUE_AT, 1);
    if (opacity <= 0) return;
    this.showing = true;
    this.renderer.setRenderTarget(null);
    this.composite.map = tracer.target.texture;
    this.composite.opacity = opacity;
    this.quad.render(this.renderer);
  }

  dispose(): void {
    this.tracer?.dispose();
    this.quad.dispose();
    this.composite.dispose();
  }

  private ensureTracer(): WebGLPathTracer {
    if (this.tracer !== null) return this.tracer;
    this.scene.environment = tracedStudio(this.renderer, this.studio, ENVIRONMENT_BLUR);

    const tracer = new WebGLPathTracer(this.renderer);
    // Composited here instead, so that it goes under the overlays and not over
    // them, and so the fallback is the frame already drawn rather than a second
    // rasterisation of the scene.
    tracer.renderToCanvas = false;
    tracer.renderDelay = 0;
    tracer.minSamples = 0;
    tracer.tiles.set(2, 2);
    // Opaque, mostly diffuse bodies under a soft studio: light that has bounced
    // more than a few times contributes nothing that can be seen.
    tracer.bounces = 4;
    // Damps the fireflies a glossy surface lit by a small bright patch gives.
    tracer.filterGlossyFactor = 0.5;
    this.tracer = tracer;
    return tracer;
  }

  private rebuild(bodies: readonly THREE.Mesh[]): void {
    for (const child of [...this.scene.children]) {
      if (child instanceof THREE.Mesh) this.scene.remove(child);
    }
    for (const body of bodies) {
      // Shared, not copied: the geometry's groups say which face takes which
      // material, and a highlighted face is a group like any other.
      const stand = new THREE.Mesh(body.geometry, body.material);
      stand.matrixAutoUpdate = false;
      stand.matrix.copy(body.matrixWorld);
      this.scene.add(stand);
    }
  }
}

/**
 * What decides whether the traced scene is out of date: each body's geometry,
 * its materials, and which faces take which of them.
 */
function signature(bodies: readonly THREE.Mesh[]): string {
  return bodies
    .map((mesh) => {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const groups = mesh.geometry.groups.map((g) => `${g.start}/${g.count}/${g.materialIndex ?? 0}`);
      return `${mesh.geometry.id}:${materials.map((m) => m.uuid).join(',')}:${groups.join(',')}`;
    })
    .join('|');
}
