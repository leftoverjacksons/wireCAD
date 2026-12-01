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
 * sees now and still count as the same. At three, a pixel just over the edge
 * between two faces took the other face's history, and the owner saw it as
 * smearing along every edge in motion. Each of the four history texels is
 * now tested on its own, so the slack nearest-texel lookup needed is gone.
 */
const SAME_SURFACE = 1.5;
/**
 * How alike, as the cosine between them, the remembered surface's normal and
 * this one's must be. Across a crease the faces are far apart in angle even
 * where they are close in position; across a tessellated curve, neighbouring
 * facets differ by a few degrees.
 */
const SAME_FACING = 0.9;
/**
 * How far, in pixels, a pixel holding a single sample is smoothed across its
 * own surface. The radius shrinks with the square root of the samples, as the
 * noise does, and is gone past about 28: a converged view is left alone.
 */
const SMOOTHING = 4;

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
  uniform sampler2D normals;
  uniform sampler2D previousNormals;
  uniform mat4 previousViewProjection;
  uniform vec2 resolution;
  uniform bool moved;
  uniform bool empty;
  uniform float tolerance;
  uniform float facing;
  uniform float cap;
  varying vec2 vUv;

  // The four history texels around where this pixel's surface was, and how
  // much of each to take: bilinear, less any that show another surface. The
  // nearest texel alone is up to half a pixel out, and over a move those
  // half pixels added up to a smear.
  vec2 tapUv[4];
  float tapWeight[4];
  // How many samples of that history to keep.
  float kept;

  void reproject() {
    kept = 0.0;
    for (int i = 0; i < 4; i++) { tapUv[i] = vUv; tapWeight[i] = 0.0; }
    if (empty) return;
    if (!moved) {
      // Nothing moved: every pixel keeps its own history, silhouettes included,
      // and the mean is exactly what it would have been without any of this.
      tapWeight[0] = 1.0;
      kept = texture2D(surface, vUv).w;
      return;
    }
    vec4 here = texture2D(gbuffer, vUv);
    // Nothing of the bodies at this pixel's centre: nothing to carry forward.
    if (here.a < 0.5) return;
    vec3 facingNow = texture2D(normals, vUv).xyz;
    vec4 clip = previousViewProjection * vec4(here.xyz, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    vec2 texel = uv * resolution - 0.5;
    vec2 base = floor(texel);
    vec2 f = texel - base;
    float total = 0.0;
    float fewest = 1.0e9;
    for (int i = 0; i < 4; i++) {
      vec2 offset = vec2(float(i - (i / 2) * 2), float(i / 2));
      vec2 t = (base + offset + 0.5) / resolution;
      if (any(lessThan(t, vec2(0.0))) || any(greaterThan(t, vec2(1.0)))) continue;
      vec4 then = texture2D(surface, t);
      vec3 facingThen = texture2D(previousNormals, t).xyz;
      // Off screen last frame, another surface, or a face turned another way.
      if (then.w <= 0.0) continue;
      // Measured off this surface's own plane, not straight-line: on a face
      // seen at a steep angle, or a fillet curving away, the same surface a
      // texel over is many pixel widths deeper. Tested in straight lines,
      // those pixels failed every frame and restarted from one sample, which
      // the owner saw as frayed bands along fillets and the sides of a boss.
      // The loose bound keeps a far-off point of the same plane out.
      vec3 apart = then.xyz - here.xyz;
      if (abs(dot(apart, facingNow)) > tolerance) continue;
      if (length(apart) > tolerance * 6.0) continue;
      if (dot(facingThen, facingNow) < facing) continue;
      vec2 w2 = mix(1.0 - f, f, offset);
      tapUv[i] = t;
      tapWeight[i] = w2.x * w2.y;
      total += tapWeight[i];
      fewest = min(fewest, then.w);
    }
    // Start again only when none of the four shows this surface. Requiring
    // half the weight failed every pixel beside an edge, where some texels
    // fall on the neighbouring face, and left a dotted line of restarts along
    // each crease and rim: the frayed bands the owner saw. A texel that
    // passes is the same surface, however little weight it had.
    if (total < 0.01) {
      for (int i = 0; i < 4; i++) tapWeight[i] = 0.0;
      return;
    }
    for (int i = 0; i < 4; i++) tapWeight[i] /= total;
    kept = min(fewest, cap);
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
  /**
   * The bodies' world normals, now and as of the last sample. The history's
   * texels are the last sample's pixels, so the normal the history was made
   * with is simply the previous one of these.
   */
  private normals: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly normalMaterial: THREE.ShaderMaterial;
  private readonly colourMaterial: THREE.ShaderMaterial;
  private readonly surfaceMaterial: THREE.ShaderMaterial;
  private readonly displayMaterial: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private readonly previousViewProjection = new THREE.Matrix4();
  private readonly viewProjection = new THREE.Matrix4();
  private empty = true;
  private sinceMove = 0;
  /** A pixel's width in model units, as of the last sample. */
  private footprint = 1;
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
    this.normals = [target(THREE.HalfFloatType, true), target(THREE.HalfFloatType, true)];
    this.normalMaterial = new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec3 vNormalWorld;
        void main() {
          vNormalWorld = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vNormalWorld;
        void main() { gl_FragColor = vec4(normalize(vNormalWorld), 1.0); }
      `,
      side: THREE.FrontSide,
    });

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
      normals: { value: null },
      previousNormals: { value: null },
      previousViewProjection: { value: new THREE.Matrix4() },
      resolution: { value: new THREE.Vector2(1, 1) },
      moved: { value: false },
      empty: { value: true },
      tolerance: { value: 1 },
      facing: { value: SAME_FACING },
      cap: { value: MOVING_CAP },
    });

    // The tracer's own alpha-weighted blend: a silhouette pixel is sometimes
    // hit and sometimes missed, and averaging its colour with the misses'
    // empty colour would darken every edge.
    this.colourMaterial = new THREE.ShaderMaterial({
      uniforms: {
        ...reprojectUniforms(),
        history: { value: null },
        fresh: { value: null },
        freshSize: { value: new THREE.Vector2(1, 1) },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        ${REPROJECT}
        uniform sampler2D history;
        uniform sampler2D fresh;
        uniform vec2 freshSize;

        // The fresh sample at this pixel. While the view moves it is traced at
        // a lower resolution than the history, and the tracer's target is
        // nearest-filtered, so it is enlarged here: bilinear over its four
        // texels, by coverage, so the background around an outline does not
        // darken it. At full resolution this is exactly the one texel under
        // the pixel, and a still view is unchanged.
        //
        // Each of the four is asked what surface it saw, by looking its centre
        // up in the full-size position and normal buffers, and only those on
        // this pixel's surface count. Blended blind, the texels straddling a
        // boss and the face it stands on smeared the boss's shaded side onto
        // the face as a dark band.
        vec4 freshAt(vec2 uv) {
          vec2 t = uv * freshSize - 0.5;
          vec2 base = floor(t);
          vec2 f = t - base;
          vec4 here = texture2D(gbuffer, uv);
          vec3 facingHere = texture2D(normals, uv).xyz;
          vec4 sum = vec4(0.0);
          vec4 blind = vec4(0.0);
          for (int i = 0; i < 4; i++) {
            vec2 offset = vec2(float(i - (i / 2) * 2), float(i / 2));
            vec2 at = clamp((base + offset + 0.5) / freshSize, 0.5 / freshSize, 1.0 - 0.5 / freshSize);
            vec2 w2 = mix(1.0 - f, f, offset);
            vec4 c = texture2D(fresh, at);
            vec4 weighted = vec4(c.rgb * c.a, c.a) * (w2.x * w2.y);
            blind += weighted;
            if (here.a > 0.5) {
              vec4 there = texture2D(gbuffer, at);
              if (there.a < 0.5) continue;
              if (dot(texture2D(normals, at).xyz, facingHere) < facing) continue;
              if (abs(dot(there.xyz - here.xyz, facingHere)) > tolerance) continue;
            }
            sum += weighted;
          }
          // None of the four saw this surface, as on a sliver narrower than a
          // traced texel: the blind blend is all there is.
          if (sum.a <= 0.0) sum = blind;
          return sum.a > 0.0 ? vec4(sum.rgb / sum.a, sum.a) : vec4(0.0);
        }

        void main() {
          reproject();
          vec4 now = freshAt(vUv);
          // The kept texels, blended by coverage so a silhouette texel's
          // colour is not diluted by the background's.
          vec4 old = vec4(0.0);
          if (kept > 0.0) {
            for (int i = 0; i < 4; i++) {
              vec4 c = texture2D(history, tapUv[i]);
              old += vec4(c.rgb * c.a, c.a) * tapWeight[i];
            }
            if (old.a > 0.0) old.rgb /= old.a;
          }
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
      uniforms: {
        colour: { value: null },
        surface: { value: null },
        gbuffer: { value: null },
        normals: { value: null },
        resolution: { value: new THREE.Vector2(1, 1) },
        footprint: { value: 1 },
        smoothing: { value: SMOOTHING },
        facing: { value: SAME_FACING },
        opaqueAt: { value: 10 },
        clip: { value: false },
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: /* glsl */ `
        uniform sampler2D colour;
        uniform sampler2D surface;
        uniform sampler2D gbuffer;
        uniform sampler2D normals;
        uniform vec2 resolution;
        uniform float footprint;
        uniform float smoothing;
        uniform float facing;
        uniform float opaqueAt;
        uniform bool clip;
        varying vec2 vUv;

        // A pixel with few samples, averaged with its neighbours on the same
        // surface: facing the same way, and in the same plane to within a
        // pixel and a half. Never across an edge into another face or the
        // background, which is what keeps the outline and the creases sharp.
        vec4 smoothed(vec4 c, float n) {
          float radius = smoothing / sqrt(max(n, 1.0));
          if (radius < 0.75) return c;
          vec4 here = texture2D(gbuffer, vUv);
          if (here.a < 0.5) return c;
          vec3 facingHere = texture2D(normals, vUv).xyz;
          vec4 sum = vec4(c.rgb * c.a, c.a);
          float weights = 1.0;
          for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
              if (dx == 0 && dy == 0) continue;
              vec2 t = vUv + vec2(float(dx), float(dy)) * (radius / 2.0) / resolution;
              vec4 there = texture2D(gbuffer, t);
              if (there.a < 0.5) continue;
              if (dot(texture2D(normals, t).xyz, facingHere) < facing) continue;
              if (abs(dot(there.xyz - here.xyz, facingHere)) > 1.5 * footprint) continue;
              float w = exp(-float(dx * dx + dy * dy) / 4.0);
              vec4 other = texture2D(colour, t);
              sum += vec4(other.rgb * other.a, other.a) * w;
              weights += w;
            }
          }
          sum /= weights;
          return sum.a > 0.0 ? vec4(sum.rgb / sum.a, sum.a) : c;
        }

        void main() {
          float n = texture2D(surface, vUv).w;
          vec4 c = smoothed(texture2D(colour, vUv), n);
          float a = c.a * clamp(n / opaqueAt, 0.0, 1.0);
          // Where the bodies are not under this pixel's centre now, the
          // rasterised edge beneath stands for the outline. A coverage carried
          // from where the outline was is what trailed behind it in motion.
          if (clip && texture2D(gbuffer, vUv).a < 0.5) a = 0.0;
          gl_FragColor = vec4(c.rgb, a);
        }
      `,
    });

    for (const material of [
      this.gbufferMaterial,
      this.normalMaterial,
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
    for (const t of this.targets()) t.setSize(width, height);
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
    this.normals.reverse();
    this.captureSurfaces(renderer, scene, camera, this.gbuffer, this.gbufferMaterial);
    this.captureSurfaces(renderer, scene, camera, this.normals[0], this.normalMaterial);

    // How wide a pixel is, in model units: the orthographic view's height over
    // the drawing buffer's.
    const footprint = (camera.top - camera.bottom) / camera.zoom / this.gbuffer.height;
    this.footprint = footprint;
    for (const material of [this.colourMaterial, this.surfaceMaterial]) {
      const u = material.uniforms;
      u.surface!.value = this.surface[0].texture;
      u.gbuffer!.value = this.gbuffer.texture;
      u.normals!.value = this.normals[0].texture;
      u.previousNormals!.value = this.normals[1].texture;
      u.resolution!.value.set(this.gbuffer.width, this.gbuffer.height);
      u.previousViewProjection!.value.copy(this.previousViewProjection);
      u.moved!.value = moved;
      u.empty!.value = this.empty;
      u.tolerance!.value = SAME_SURFACE * footprint;
    }
    this.colourMaterial.uniforms.history!.value = this.colour[0].texture;
    this.colourMaterial.uniforms.fresh!.value = fresh;
    const freshImage = fresh.image as { width: number; height: number };
    this.colourMaterial.uniforms.freshSize!.value.set(freshImage.width, freshImage.height);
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
    u.gbuffer!.value = this.gbuffer.texture;
    u.normals!.value = this.normals[0].texture;
    u.resolution!.value.set(this.gbuffer.width, this.gbuffer.height);
    u.footprint!.value = this.footprint;
    u.clip!.value = true;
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
    for (const t of this.targets()) t.dispose();
    for (const m of [
      this.gbufferMaterial,
      this.normalMaterial,
      this.colourMaterial,
      this.surfaceMaterial,
      this.displayMaterial,
    ]) {
      m.dispose();
    }
    this.quad.dispose();
  }

  private targets(): THREE.WebGLRenderTarget[] {
    return [...this.colour, ...this.surface, ...this.normals, this.display, this.gbuffer];
  }

  /** Draws the bodies as the camera sees them now, through `material`, into `target`. */
  private captureSurfaces(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    target: THREE.WebGLRenderTarget,
    material: THREE.ShaderMaterial,
  ): void {
    const clearColour = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    renderer.clear(true, true, false);
    scene.background = null;
    scene.overrideMaterial = material;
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
