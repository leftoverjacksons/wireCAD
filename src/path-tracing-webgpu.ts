import * as THREE from 'three';
import { NeutralToneMapping, WebGPURenderer } from 'three/webgpu';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { OIDNDenoiser, WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { initUNetFromURL } from 'oidn-web';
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
 * Samples per pixel at which tracing stops and the denoiser runs. Lower than
 * the WebGL tracer's 128: the samples are drawn from a low-discrepancy sequence
 * and finished by a neural denoiser, not by a smoothing filter that needs the
 * noise small to begin with.
 */
const MAX_SAMPLES = 64;
/** Fully opaque at this many samples; the raster shows through until then. */
const OPAQUE_AT = 6;
/** How often the sample count is read back, which costs a GPU round trip. */
const COUNT_INTERVAL_MS = 400;
/**
 * The smaller of Open Image Denoise's guided models: 641 kB against 1.8 MB, and
 * cheaper per tile. Served beside the page from `public/weights`.
 */
const WEIGHTS = 'weights/rt_hdr_alb_nrm_small.tza';

/**
 * The WebGPU path tracer, laid over the rasterised bodies exactly as the WebGL
 * one is: traced alone on a transparent background, faded in over the raster,
 * under the overlays.
 *
 * It renders into a canvas of its own, which is never shown: the viewport is
 * WebGL, and moving all of it to WebGPU would cost things WebGPU lacks, such as
 * points larger than a pixel. Each frame the tracer has drawn, its canvas is
 * uploaded into a WebGL texture in the same task, while the WebGPU canvas still
 * holds the frame, and composited from there.
 *
 * Starting is asynchronous and can fail: no WebGPU, no adapter, or a device
 * lost later. Any of them sets `failed`, and the viewport falls back to the
 * WebGL tracer.
 */
export class WebGpuPathTracing implements Tracer {
  private renderer: WebGPURenderer | null = null;
  private tracer: WebGPUPathTracer | null = null;
  private denoiser: OIDNDenoiser | null = null;
  private readonly canvas = document.createElement('canvas');
  private readonly scene = new THREE.Scene();
  private readonly texture: THREE.CanvasTexture;
  private readonly composite: THREE.MeshBasicMaterial;
  private readonly quad: FullScreenQuad;
  private bodiesKey = '';
  private sceneStale = true;
  private cameraStale = true;
  private stillFrames = 0;
  private showing = false;
  private counted = 0;
  private finished = false;
  private countPending = false;
  private lastCount = 0;
  private broken = false;
  /** Bumped on every restart, so a count read back for the last view is dropped. */
  private generation = 0;

  constructor(
    private readonly gl: THREE.WebGLRenderer,
    private readonly camera: THREE.OrthographicCamera,
    lights: readonly THREE.DirectionalLight[],
    /** The rasteriser's studio, as the PMREM it lights the bodies with. */
    studio: THREE.Texture,
    environmentIntensity: number,
  ) {
    this.scene.add(...tracedLights(lights));
    // Made on the WebGL side, which can read it back; it reaches the WebGPU
    // device as plain data.
    this.scene.environment = tracedStudio(gl, studio, ENVIRONMENT_BLUR);
    this.scene.environmentIntensity = environmentIntensity * TRACED_EXPOSURE;
    this.scene.background = null;

    this.texture = new THREE.CanvasTexture(this.canvas);
    // The WebGPU renderer has already tone-mapped and encoded it for display.
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.composite = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      toneMapped: false,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.composite);

    void this.start();
  }

  get failed(): boolean {
    return this.broken;
  }

  get samples(): number {
    return this.showing ? this.counted : 0;
  }

  cameraMoved(): void {
    this.cameraStale = true;
    this.stillFrames = 0;
  }

  draw(bodies: readonly THREE.Mesh[]): void {
    const key = bodiesSignature(bodies);
    if (key !== this.bodiesKey) {
      this.bodiesKey = key;
      this.sceneStale = true;
      this.stillFrames = 0;
    }

    this.stillFrames += 1;
    this.showing = false;
    const tracer = this.tracer;
    if (tracer === null || this.broken) return;
    if (bodies.length === 0 || this.stillFrames <= SETTLE_FRAMES) return;

    this.matchSize();
    if (this.sceneStale) {
      replaceStandIns(this.scene, bodies);
      tracer.setScene(this.scene, this.camera);
      this.restart();
      this.sceneStale = false;
      this.cameraStale = false;
    } else if (this.cameraStale) {
      tracer.updateCamera();
      this.restart();
      this.cameraStale = false;
    }

    // Once the samples are in and the denoiser has finished, the last upload
    // is the picture, and neither GPU has anything more to do.
    if (!this.finished) {
      tracer.renderSample();
      this.texture.needsUpdate = true;
      this.measure(tracer);
      this.finished =
        this.counted >= MAX_SAMPLES && (this.denoiser === null || this.denoiser.complete);
    }

    const opacity = Math.min(this.counted / OPAQUE_AT, 1);
    if (opacity <= 0) return;
    this.showing = true;
    this.gl.setRenderTarget(null);
    this.composite.opacity = opacity;
    this.quad.render(this.gl);
  }

  dispose(): void {
    this.tracer?.dispose();
    this.renderer?.dispose();
    this.texture.dispose();
    this.composite.dispose();
    this.quad.dispose();
  }

  private async start(): Promise<void> {
    try {
      if (!('gpu' in navigator)) throw new Error('this browser has no WebGPU');
      const renderer = new WebGPURenderer({ canvas: this.canvas, alpha: true, antialias: false });
      await renderer.init();
      // three falls back to WebGL2 by itself when WebGPU is missing, and the
      // tracer's compute kernels cannot run there.
      const backend = renderer.backend as { isWebGPUBackend?: boolean };
      if (backend.isWebGPUBackend !== true) throw new Error('WebGPU is unavailable');
      renderer.onDeviceLost = (info) => {
        console.warn('WebGPU path tracer: device lost, falling back to WebGL', info);
        this.broken = true;
      };
      // Where nothing is hit the tracer shows the clear colour, so clearing to
      // nothing leaves the background for the rasteriser's gradient and grid.
      renderer.setClearColor(0x000000, 0);
      renderer.toneMapping = NeutralToneMapping;

      const tracer = new WebGPUPathTracer(renderer);
      // The fading is done here, against the raster, rather than by the tracer
      // against its own low-resolution preview.
      tracer.renderDelay = 0;
      tracer.dynamicLowRes = false;
      tracer.minSamples = 1;
      tracer.fadeDuration = 0;
      tracer.maxSamples = MAX_SAMPLES;
      tracer.maxBounces = 4;
      tracer.filterGlossyFactor = 0.5;

      const denoiser = new OIDNDenoiser({
        initUNetFromURL,
        auxWeightsUrl: new URL(WEIGHTS, document.baseURI).href,
      });
      denoiser.addEventListener('error', (event) => {
        // The raw image is still a picture; only the last refinement is lost.
        console.warn('WebGPU path tracer: the denoiser could not run', event);
        tracer.setDenoiser(null);
        this.denoiser = null;
      });
      tracer.setDenoiser(denoiser);

      this.renderer = renderer;
      this.tracer = tracer;
      this.denoiser = denoiser;
      console.info('Path tracing on WebGPU');
    } catch (error) {
      console.warn('WebGPU path tracer unavailable, using WebGL:', error);
      this.broken = true;
    }
  }

  private restart(): void {
    this.counted = 0;
    this.lastCount = 0;
    this.generation += 1;
    this.finished = false;
  }

  /** Keeps the tracer's canvas the size of the viewport's drawing buffer. */
  private matchSize(): void {
    const renderer = this.renderer;
    if (renderer === null) return;
    const ratio = this.gl.getPixelRatio();
    const size = this.gl.getSize(new THREE.Vector2());
    const current = renderer.getSize(new THREE.Vector2());
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
    if (current.x !== size.x || current.y !== size.y) renderer.setSize(size.x, size.y, false);
  }

  /** Reads the sample count back now and then; the GPU round trip is not free. */
  private measure(tracer: WebGPUPathTracer): void {
    const now = performance.now();
    if (this.countPending || now - this.lastCount < COUNT_INTERVAL_MS) return;
    this.countPending = true;
    this.lastCount = now;
    const generation = this.generation;
    tracer
      .getSampleCountsAsync()
      .then((counts) => {
        if (generation === this.generation) this.counted = counts.min;
      })
      .catch(() => {
        // A lost device reports itself through onDeviceLost.
      })
      .finally(() => {
        this.countPending = false;
      });
  }
}
