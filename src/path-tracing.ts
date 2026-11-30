import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { DenoiseMaterial, WebGLPathTracer } from 'three-gpu-pathtracer';
import { Accumulation } from './accumulation.js';
import { tracedStudio } from './traced-studio.js';
import type { Tracer } from './tracing-common.js';
import {
  ENVIRONMENT_BLUR,
  SETTLE_FRAMES,
  TRACED_EXPOSURE,
  bodiesSignature,
  replaceStandIns,
  tracedLights,
} from './tracing-common.js';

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
 *
 * The samples are averaged here, not in the tracer: it is asked for one at a
 * time and reset after each, and `Accumulation` keeps the mean. A still view
 * converges exactly as it would in the tracer. The point is that a history
 * held here can be carried across a camera move (docs/temporal-reuse.md).
 */
export class PathTracing implements Tracer {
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
  private readonly accumulation = new Accumulation();
  private readonly drawingBuffer = new THREE.Vector2();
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
    this.scene.add(...tracedLights(lights));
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

  get failed(): boolean {
    return this.broken;
  }

  /** Samples per pixel in the traced image on screen, or zero when none is. */
  get samples(): number {
    return this.showing ? this.accumulation.count : 0;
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
    const key = bodiesSignature(bodies);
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
      this.renderer.getDrawingBufferSize(this.drawingBuffer);
      this.accumulation.setSize(this.drawingBuffer.x, this.drawingBuffer.y);
      if (this.sceneStale) {
        replaceStandIns(this.scene, bodies);
        tracer.setScene(this.scene, this.camera);
        this.accumulation.reset();
        this.sceneStale = false;
        this.cameraStale = false;
      } else if (this.cameraStale) {
        tracer.updateCamera();
        this.accumulation.reset();
        this.cameraStale = false;
      }
      if (this.accumulation.count < MAX_SAMPLES) {
        tracer.renderSample();
        // A sample is whole once its last tile is in; the tracer's own count
        // goes up by a quarter a tile. Taken then, and the tracer started
        // over, its target holds that one sample and nothing older.
        if (tracer.samples >= 1) {
          this.accumulation.add(this.renderer, tracer.target.texture);
          tracer.reset();
        }
      }
    } catch (error) {
      // Once, not every frame: a tracer that cannot be built here will not be
      // built on the next try either, and each try allocates a new one. With
      // three 0.187 that ran the page out of memory in under a minute.
      console.error('path tracing failed; the rasterised view carries on', error);
      this.broken = true;
      this.renderer.setRenderTarget(null);
      return;
    }

    const opacity = Math.min(this.accumulation.count / OPAQUE_AT, 1);
    if (opacity <= 0) return;
    this.showing = true;
    this.renderer.setRenderTarget(null);
    this.composite.map = this.accumulation.texture;
    this.composite.opacity = opacity;
    this.quad.render(this.renderer);
  }

  dispose(): void {
    this.tracer?.dispose();
    this.accumulation.dispose();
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
}
