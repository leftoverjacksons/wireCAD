import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Samples a moving pixel may carry forward. Shading that depends on where it is
 * seen from, such as a reflection, changes as the view turns, and a history much
 * longer than this would drag the old view's version along behind it.
 */
const MOVING_CAP = 16;
/**
 * How far, in pixels' widths, a remembered surface may be from the one a pixel
 * sees now and still count as the same. Nearest-texel lookup is up to half a
 * pixel out, and a face seen at a grazing angle spreads its depth across a
 * pixel; past a few widths it is a different surface.
 */
const SAME_SURFACE = 3;

const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Where a pixel's history is, and whether it can be kept: the one decision
 * both history passes make, so they can never disagree about it.
 */
const REPROJECT = /* glsl */ `
  uniform sampler2D surface;
  uniform sampler2D gbuffer;
  uniform mat4 previousViewProjection;
  uniform bool moved;
  uniform bool empty;
  uniform float tolerance;
  uniform float cap;
  varying vec2 vUv;

  // The history's uv for this pixel, and how many samples of it to keep.
  vec2 previousUv;
  float kept;

  void reproject() {
    previousUv = vUv;
    kept = 0.0;
    if (empty) return;
    if (!moved) {
      // Nothing moved: every pixel keeps its own history, silhouettes included,
      // and the mean is exactly what it would have been without any of this.
      kept = texture2D(surface, vUv).w;
      return;
    }
    vec4 here = texture2D(gbuffer, vUv);
    // Nothing of the bodies at this pixel's centre: nothing to carry forward.
    if (here.a < 0.5) return;
    vec4 clip = previousViewProjection * vec4(here.xyz, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;
    vec4 then = texture2D(surface, uv);
    // Off screen last frame, or another surface was there: newly revealed.
    if (then.w <= 0.0 || distance(then.xyz, here.xyz) > tolerance) return;
    previousUv = uv;
    kept = min(then.w, cap);
  }
`;

/**
 * Traced samples and where they were taken, carried from frame to frame.
 *
 * Each pixel's history holds a colour, the world position it is a colour of,
 * and how many samples went into it. When the camera moves, a pixel finds
 * where its surface was on screen last frame through that frame's
 * view-projection, and keeps that history if the same surface is still there.
 * A pixel whose surface was hidden or off screen starts from its fresh sample
 * alone. See docs/temporal-reuse.md.
 */
export class History {
  private colour: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private surface: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly display: THREE.WebGLRenderTarget;
  /** What the camera sees of the bodies now: world position, and 1 where hit. */
  private readonly gbuffer: THREE.WebGLRenderTarget;
  private readonly gbufferMaterial: THREE.ShaderMaterial;
  private readonly colourMaterial: THREE.ShaderMaterial;
  private readonly surfaceMaterial: THREE.ShaderMaterial;
  private readonly displayMaterial: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly previousViewProjection = new THREE.Matrix4();
  private readonly viewProjection = new THREE.Matrix4();
  private empty = true;
  private sinceMove = 0;
  /** Whether the display image belongs to the current history, not a dropped one. */
  private presented = false;

  constructor() {
    const target = (type: THREE.TextureDataType, depth = false): THREE.WebGLRenderTarget =>
      new THREE.WebGLRenderTarget(1, 1, {
        type,
        depthBuffer: depth,
        // Texel for texel: filtering would blur the history into itself and
        // average positions from two surfaces into one that is neither.
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      });
    this.colour = [target(THREE.HalfFloatType), target(THREE.HalfFloatType)];
    this.surface = [target(THREE.FloatType), target(THREE.FloatType)];
    this.display = target(THREE.HalfFloatType);
    this.gbuffer = target(THREE.FloatType, true);

    this.gbufferMaterial = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec3 vWorld;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = world.xyz;
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vWorld;
        void main() { gl_FragColor = vec4(vWorld, 1.0); }
      `,
      side: THREE.FrontSide,
    });

    const reprojectUniforms = (): Record<string, THREE.IUniform> => ({
      surface: { value: null },
      gbuffer: { value: null },
      previousViewProjection: { value: new THREE.Matrix4() },
      moved: { value: false },
      empty: { value: true },
      tolerance: { value: 1 },
      cap: { value: MOVING_CAP },
    });

    // The tracer's own alpha-weighted blend: a silhouette pixel is sometimes
    // hit and sometimes missed, and averaging its colour with the misses'
    // empty colour would darken every edge.
    this.colourMaterial = new THREE.ShaderMaterial({
      uniforms: { ...reprojectUniforms(), history: { value: null }, fresh: { value: null } },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        ${REPROJECT}
        uniform sampler2D history;
        uniform sampler2D fresh;
        void main() {
          reproject();
          vec4 now = texture2D(fresh, vUv);
          vec4 old = kept > 0.0 ? texture2D(history, previousUv) : vec4(0.0);
          float weight = 1.0 / (kept + 1.0);
          float keep = 1.0 - weight;
          float alpha = old.a * keep + now.a * weight;
          gl_FragColor = alpha == 0.0
            ? vec4(0.0)
            : vec4(old.rgb * (keep * old.a / alpha) + now.rgb * (weight * now.a / alpha), alpha);
        }
      `,
    });

    this.surfaceMaterial = new THREE.ShaderMaterial({
      uniforms: reprojectUniforms(),
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        ${REPROJECT}
        void main() {
          reproject();
          vec4 here = texture2D(gbuffer, vUv);
          // A miss is given a position no surface can match, so a body that
          // later moves under this pixel cannot inherit the background.
          vec3 position = here.a > 0.5 ? here.xyz : vec3(1.0e20);
          gl_FragColor = vec4(position, kept + 1.0);
        }
      `,
    });

    // Each pixel fades in by its own count, so a newly revealed patch shows
    // the raster under it until its samples catch up, not raw grain.
    this.displayMaterial = new THREE.ShaderMaterial({
      uniforms: { colour: { value: null }, surface: { value: null }, opaqueAt: { value: 10 } },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D colour;
        uniform sampler2D surface;
        uniform float opaqueAt;
        varying vec2 vUv;
        void main() {
          vec4 c = texture2D(colour, vUv);
          float n = texture2D(surface, vUv).w;
          gl_FragColor = vec4(c.rgb, c.a * clamp(n / opaqueAt, 0.0, 1.0));
        }
      `,
    });

    for (const material of [
      this.gbufferMaterial,
      this.colourMaterial,
      this.surfaceMaterial,
      this.displayMaterial,
    ]) {
      // World positions and linear light; nothing here is for display as is.
      material.toneMapped = false;
      material.blending = THREE.NoBlending;
    }
    for (const material of [this.colourMaterial, this.surfaceMaterial, this.displayMaterial]) {
      material.depthTest = false;
      material.depthWrite = false;
    }
  }

  /** Samples taken since the camera last moved or the history was dropped. */
  get samplesSinceMove(): number {
    return this.sinceMove;
  }

  /**
   * Whether there is an image to show. After a reset the display still holds
   * the dropped history, which shown for even a frame is a ghost of the old
   * model.
   */
  get ready(): boolean {
    return this.presented && !this.empty;
  }

  /** The image to composite, its alpha already faded by each pixel's count. */
  get texture(): THREE.Texture {
    return this.display.texture;
  }

  /** Matches the drawing buffer; a new size drops the history. */
  setSize(width: number, height: number): void {
    if (this.gbuffer.width === width && this.gbuffer.height === height) return;
    for (const t of [...this.colour, ...this.surface, this.display, this.gbuffer]) t.setSize(width, height);
    this.reset();
  }

  /**
   * Says the camera has moved. Without reuse the history goes, as it always
   * did. With it, each pixel's history waits to be reprojected by the next
   * sample, and nothing is shown until then: the last image belongs to the
   * old view, and left on screen it sat over the model in the wrong place.
   * Restarting the count is what makes the next sample be taken at all, since
   * a converged view had stopped tracing.
   */
  cameraMoved(reuse: boolean): void {
    if (!reuse) {
      this.reset();
      return;
    }
    this.sinceMove = 0;
    this.presented = false;
  }

  /** Drops every pixel's history, as a new model or a reset tracer must. */
  reset(): void {
    this.empty = true;
    this.sinceMove = 0;
    this.presented = false;
  }

  /**
   * Blends one fresh sample, traced from `camera`, into the history. With
   * `reuse` off a moved camera drops the history, as the tracer always did;
   * on, each pixel carries forward what it can.
   */
  add(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.OrthographicCamera,
    fresh: THREE.Texture,
    reuse: boolean,
  ): void {
    camera.updateMatrixWorld();
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const moved = !this.empty && !sameMatrix(this.viewProjection, this.previousViewProjection);
    if (moved && !reuse) this.reset();
    if (moved) this.sinceMove = 0;

    const previous = renderer.getRenderTarget();
    const background = scene.background;
    this.captureSurfaces(renderer, scene, camera);

    // How wide a pixel is, in model units: the orthographic view's height over
    // the drawing buffer's.
    const footprint = (camera.top - camera.bottom) / camera.zoom / this.gbuffer.height;
    for (const material of [this.colourMaterial, this.surfaceMaterial]) {
      const u = material.uniforms;
      u.surface!.value = this.surface[0].texture;
      u.gbuffer!.value = this.gbuffer.texture;
      u.previousViewProjection!.value.copy(this.previousViewProjection);
      u.moved!.value = moved;
      u.empty!.value = this.empty;
      u.tolerance!.value = SAME_SURFACE * footprint;
    }
    this.colourMaterial.uniforms.history!.value = this.colour[0].texture;
    this.colourMaterial.uniforms.fresh!.value = fresh;
    this.pass(renderer, this.colourMaterial, this.colour[1]);
    this.pass(renderer, this.surfaceMaterial, this.surface[1]);
    this.colour.reverse();
    this.surface.reverse();

    this.previousViewProjection.copy(this.viewProjection);
    this.empty = false;
    this.sinceMove += 1;
    scene.background = background;
    renderer.setRenderTarget(previous);
  }

  /** Refreshes the faded image; `opaqueAt` is the count at which a pixel is fully traced. */
  present(renderer: THREE.WebGLRenderer, opaqueAt: number): void {
    const u = this.displayMaterial.uniforms;
    u.colour!.value = this.colour[0].texture;
    u.surface!.value = this.surface[0].texture;
    u.opaqueAt!.value = opaqueAt;
    const previous = renderer.getRenderTarget();
    this.pass(renderer, this.displayMaterial, this.display);
    renderer.setRenderTarget(previous);
    this.presented = true;
  }

  /** A pixel's sample count and coverage, in drawing-buffer pixels from the top left. */
  at(renderer: THREE.WebGLRenderer, x: number, y: number): { samples: number; coverage: number } {
    if (this.empty) return { samples: 0, coverage: 0 };
    const row = this.gbuffer.height - 1 - Math.round(y);
    const column = Math.round(x);
    const surface = new Float32Array(4);
    renderer.readRenderTargetPixels(this.surface[0], column, row, 1, 1, surface);
    const colour = new Uint16Array(4);
    renderer.readRenderTargetPixels(this.colour[0], column, row, 1, 1, colour);
    return { samples: surface[3]!, coverage: THREE.DataUtils.fromHalfFloat(colour[3]!) };
  }

  dispose(): void {
    for (const t of [...this.colour, ...this.surface, this.display, this.gbuffer]) t.dispose();
    for (const m of [this.gbufferMaterial, this.colourMaterial, this.surfaceMaterial, this.displayMaterial]) {
      m.dispose();
    }
    this.quad.dispose();
  }

  private captureSurfaces(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ): void {
    const clearColour = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    renderer.setRenderTarget(this.gbuffer);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    renderer.clear(true, true, false);
    scene.background = null;
    scene.overrideMaterial = this.gbufferMaterial;
    // The viewport has its camera on the bodies' own layer at this point in
    // the frame, and the stand-ins are on the default one. Left as it was,
    // this drew nothing, every pixel looked newly revealed, and no history
    // survived a move.
    const layers = camera.layers.mask;
    camera.layers.enableAll();
    renderer.render(scene, camera);
    camera.layers.mask = layers;
    scene.overrideMaterial = null;
    renderer.setClearColor(clearColour, clearAlpha);
    renderer.autoClear = autoClear;
  }

  private pass(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): void {
    renderer.setRenderTarget(target);
    this.quad.material = material;
    this.quad.render(renderer);
  }
}

/** Whether two view-projections are the same view, allowing for rounding. */
function sameMatrix(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  return a.elements.every((value, i) => {
    const other = b.elements[i]!;
    return Math.abs(value - other) <= 1e-9 * (Math.abs(value) + Math.abs(other)) + 1e-12;
  });
}
