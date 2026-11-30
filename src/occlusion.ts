import type * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * Occlusion is not worked out while the view or the model is moving, so moving
 * them costs what it did before occlusion existed. Once they have been still for
 * this many frames it is worked out once, at full size, and faded in over
 * FADE_SECONDS rather than switched on, then reused until something moves.
 */
const SETTLE_FRAMES = 3;
const FADE_SECONDS = 0.2;

/**
 * Ground-truth ambient occlusion, multiplied over whatever is already on the
 * canvas, and only worked out again when it could have changed.
 *
 * Occlusion depends on nothing but where the camera is and what the bodies are,
 * and in a CAD viewport both are still most of the time. While they are, the
 * last result is laid over the new frame as it is: one full-screen multiply.
 *
 * The pass is used for its occlusion and nothing else. Its own way of applying
 * the result needs the frame in a render target, which would put the whole
 * scene through an extra target and two more full-screen copies every frame.
 */
export class Occlusion {
  private readonly pass: GTAOPass;
  // Its own quad: the pass's drawing helper is private, and its published type
  // and its shipped name disagree.
  private readonly quad = new FullScreenQuad();
  /** When the result now held was worked out, or null if it is out of date. */
  private computedAt: number | null = null;
  private stillFrames = 0;

  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    this.pass = new GTAOPass(scene, camera, 1, 1);
    this.pass.output = GTAOPass.OUTPUT.Off;
    // More than the pass's defaults: the denoiser's defaults leave the sampling
    // pattern showing as speckle in a soft shadow on a flat face.
    this.pass.updateGtaoMaterial({ samples: 24 });
    this.pass.updatePdMaterial({ samples: 24, rings: 3, radius: 12, lumaPhi: 10 });
  }

  /**
   * In drawing-buffer pixels, which is to say after the device pixel ratio.
   * Full size: at half, the speckle shows even after denoising.
   */
  setSize(width: number, height: number): void {
    this.pass.setSize(Math.max(Math.round(width), 1), Math.max(Math.round(height), 1));
    this.invalidate();
  }

  /** How far, in model units, a surface can shade another. */
  setReach(reach: number): void {
    this.pass.updateGtaoMaterial({ radius: reach, thickness: reach });
    this.invalidate();
  }

  /** Says that the camera or the bodies have changed since the last frame. */
  invalidate(): void {
    this.computedAt = null;
    this.stillFrames = 0;
  }

  /**
   * Darkens the canvas where the bodies the camera currently sees occlude one
   * another. The camera's layers decide what counts as a body.
   */
  apply(renderer: THREE.WebGLRenderer, intensity: number): void {
    const now = performance.now();
    if (this.computedAt === null) {
      this.stillFrames += 1;
      if (this.stillFrames <= SETTLE_FRAMES) return;
      // With its output off, the pass only fills its own targets; it is handed
      // no buffers because it reads and writes none.
      this.pass.render(renderer, null!, null!, 0, false);
      this.computedAt = now;
    }

    const faded = Math.min((now - this.computedAt) / 1000 / FADE_SECONDS, 1);
    renderer.setRenderTarget(null);
    const blend = this.pass.blendMaterial;
    blend.uniforms.intensity!.value = intensity * faded;
    blend.uniforms.tDiffuse!.value = this.pass.pdRenderTarget.texture;
    this.quad.material = blend;
    this.quad.render(renderer);
  }

  dispose(): void {
    this.quad.dispose();
    this.pass.dispose();
  }
}
