import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { DenoiseMaterial, WebGLPathTracer } from 'three-gpu-pathtracer';
import { History } from './history.js';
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
 * The resolution traced at while the view moves, as a fraction of the drawing
 * buffer's on each side: a quarter of the pixels, so about a quarter of the
 * cost a frame. History stays full size, and the outline is clipped to the
 * full-size raster, so only the shading inside a face is coarser, and only
 * until the view rests and full-size samples take over (stage 4 of
 * docs/temporal-reuse.md).
 */
const MOVING_SCALE = 0.5;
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
 * time and reset after each, and `History` keeps the mean. A still view
 * converges exactly as it would in the tracer. With `reuse` on, tracing also
 * carries on while the view moves, one whole sample a frame, and each pixel
 * keeps what it had whenever its surface is still in view
 * (docs/temporal-reuse.md).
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
  private readonly history = new History();
  /** Where tracing stops. A field, so a suite can reach it in seconds. */
  sampleLimit = MAX_SAMPLES;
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
    /** Carry samples across camera moves rather than starting again after each. */
    private readonly reuse = false,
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
    return this.showing ? this.history.samplesSinceMove : 0;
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
    if (this.broken || bodies.length === 0) return;
    // Without reuse, a moving view is the rasteriser's alone, as it always was.
    const settled = this.stillFrames > SETTLE_FRAMES;
    if (!this.reuse && !settled) return;

    let tracer: WebGLPathTracer;
    try {
      tracer = this.ensureTracer();
      this.renderer.getDrawingBufferSize(this.drawingBuffer);
      this.history.setSize(this.drawingBuffer.x, this.drawingBuffer.y);
      if (this.sceneStale) {
        replaceStandIns(this.scene, bodies);
        tracer.setScene(this.scene, this.camera);
        this.history.reset();
        this.sceneStale = false;
        this.cameraStale = false;
      } else if (this.cameraStale) {
        tracer.updateCamera();
        this.history.cameraMoved(this.reuse);
        this.cameraStale = false;
      }
      // While moving, a whole sample every frame, or every frame would reset a
      // sample before its last tile was in. Once settled, a quarter per frame
      // keeps the interface responsive as it converges.
      const tiles = settled ? 2 : 1;
      if (tracer.tiles.x !== tiles) tracer.tiles.set(tiles, tiles);
      const scale = settled ? 1 : MOVING_SCALE;
      if (tracer.renderScale !== scale) tracer.renderScale = scale;
      if (this.history.samplesSinceMove < this.sampleLimit) {
        tracer.renderSample();
        // A sample is whole once its last tile is in. Taken then, and the
        // tracer started over, its target holds that one sample and nothing
        // older.
        if (tracer.samples >= 1) {
          this.history.add(this.renderer, this.scene, this.camera, tracer.target.texture, this.reuse);
          tracer.reset();
          this.history.present(this.renderer, OPAQUE_AT);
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

    // Without reuse the history was dropped when the view moved, and nothing
    // shows until it has samples again; with it, each pixel fades in by its own
    // count, which History.present has already folded into the alpha.
    if (!this.history.ready) return;
    if (this.history.samplesSinceMove === 0 && !this.reuse) return;
    this.showing = true;
    this.renderer.setRenderTarget(null);
    this.composite.map = this.history.texture;
    this.composite.opacity = 1;
    this.quad.render(this.renderer);
  }

  /**
   * A pixel's history, in client coordinates: how many samples it holds and
   * how much of it the bodies cover. For tests that must tell a carried
   * history from a fresh one, which the picture alone cannot show.
   */
  historyAt(clientX: number, clientY: number): { samples: number; coverage: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ratio = this.renderer.getPixelRatio();
    return this.history.at(this.renderer, (clientX - rect.left) * ratio, (clientY - rect.top) * ratio);
  }

  dispose(): void {
    this.tracer?.dispose();
    this.history.dispose();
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
