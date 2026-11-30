import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * A running mean of traced samples, kept outside the tracer.
 *
 * The tracer is asked for one fresh sample at a time and reset after each;
 * this blends that sample into its history. While the view is still that is
 * exactly what the tracer would do itself. Holding the history here is what
 * will let it outlive a camera move, by reprojecting it into the new view
 * rather than throwing it away (docs/temporal-reuse.md).
 *
 * The blend is the tracer's own, weighted by alpha: a pixel on a silhouette is
 * sometimes hit and sometimes missed, and averaging its colour with the misses'
 * empty colour, rather than by coverage, would darken every edge.
 */
export class Accumulation {
  private read: THREE.WebGLRenderTarget;
  private write: THREE.WebGLRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private samples = 0;

  constructor() {
    const make = (): THREE.WebGLRenderTarget =>
      new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        // Read texel for texel; filtering would blur the history into itself.
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      });
    this.read = make();
    this.write = make();

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        history: { value: null },
        fresh: { value: null },
        weight: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D history;
        uniform sampler2D fresh;
        uniform float weight;
        varying vec2 vUv;
        void main() {
          vec4 old = texture2D(history, vUv);
          vec4 now = texture2D(fresh, vUv);
          float keep = 1.0 - weight;
          float alpha = old.a * keep + now.a * weight;
          if (alpha == 0.0) {
            gl_FragColor = vec4(0.0);
          } else {
            gl_FragColor = vec4(
              old.rgb * (keep * old.a / alpha) + now.rgb * (weight * now.a / alpha),
              alpha
            );
          }
        }
      `,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NoBlending,
    });
    // Linear light in, linear light out; the composite tone-maps it once.
    this.material.toneMapped = false;
    this.quad = new FullScreenQuad(this.material);
  }

  /** Samples per pixel in the history. */
  get count(): number {
    return this.samples;
  }

  /** The accumulated image, in linear light with coverage in alpha. */
  get texture(): THREE.Texture {
    return this.read.texture;
  }

  /** Matches the drawing buffer; a new size starts the history again. */
  setSize(width: number, height: number): void {
    if (this.read.width === width && this.read.height === height) return;
    this.read.setSize(width, height);
    this.write.setSize(width, height);
    this.reset();
  }

  reset(): void {
    this.samples = 0;
  }

  /** Blends one fresh sample into the history, as sample n + 1 of a mean. */
  add(renderer: THREE.WebGLRenderer, fresh: THREE.Texture): void {
    const previous = renderer.getRenderTarget();
    this.material.uniforms.history!.value = this.read.texture;
    this.material.uniforms.fresh!.value = fresh;
    // The first sample replaces whatever the history held, so a reset needs no
    // clear.
    this.material.uniforms.weight!.value = 1 / (this.samples + 1);
    renderer.setRenderTarget(this.write);
    this.quad.render(renderer);
    renderer.setRenderTarget(previous);
    [this.read, this.write] = [this.write, this.read];
    this.samples += 1;
  }

  dispose(): void {
    this.read.dispose();
    this.write.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
