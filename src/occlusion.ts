import type * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * While the view moves, occlusion is worked out at half the drawing buffer's
 * size on each side: a quarter of the cost, and the speckle that the coarser
 * sampling leaves at the edge of a contact shadow is not seen in motion. Once
 * the view has been still this many frames it is worked out once more at full
 * size, which is clean, and then reused until something moves again.
 */
const ROUGH_SCALE = 0.5;
const SETTLE_FRAMES = 3;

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
  private readonly rough: GTAOPass;
  private readonly fine: GTAOPass;
  // Its own quad: the pass's drawing helper is private, and its published type
  // and its shipped name disagree.
  private readonly quad = new FullScreenQuad();
  /** Which pass holds an up-to-date result, if either does. */
  private current: GTAOPass | null = null;
  private stillFrames = 0;

  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    const make = (): GTAOPass => {
      const pass = new GTAOPass(scene, camera, 1, 1);
      pass.output = GTAOPass.OUTPUT.Off;
      // More than the pass's defaults: the denoiser's defaults leave the
      // sampling pattern showing in a soft shadow on a flat face.
      pass.updateGtaoMaterial({ samples: 24 });
      pass.updatePdMaterial({ samples: 24, rings: 3, radius: 12, lumaPhi: 10 });
      return pass;
    };
    this.rough = make();
    this.fine = make();
  }

  /** In drawing-buffer pixels, which is to say after the device pixel ratio. */
  setSize(width: number, height: number): void {
    this.rough.setSize(
      Math.max(Math.round(width * ROUGH_SCALE), 1),
      Math.max(Math.round(height * ROUGH_SCALE), 1),
    );
    this.fine.setSize(Math.max(Math.round(width), 1), Math.max(Math.round(height), 1));
    this.invalidate();
  }

  /** How far, in model units, a surface can shade another. */
  setReach(reach: number): void {
    for (const pass of [this.rough, this.fine]) {
      pass.updateGtaoMaterial({ radius: reach, thickness: reach });
    }
    this.invalidate();
  }

  /** Says that the camera or the bodies have changed since the last frame. */
  invalidate(): void {
    this.current = null;
    this.stillFrames = 0;
  }

  /**
   * Darkens the canvas where the bodies the camera currently sees occlude one
   * another. The camera's layers decide what counts as a body.
   */
  apply(renderer: THREE.WebGLRenderer, intensity: number): void {
    this.stillFrames += 1;
    const wanted =
      this.current === null ? this.rough : this.stillFrames > SETTLE_FRAMES ? this.fine : null;
    if (wanted !== null && wanted !== this.current) {
      // With its output off, the pass only fills its own targets; it is handed
      // no buffers because it reads and writes none.
      wanted.render(renderer, null!, null!, 0, false);
      this.current = wanted;
    }
    const source = this.current;
    if (source === null) return;

    renderer.setRenderTarget(null);
    const blend = source.blendMaterial;
    blend.uniforms.intensity!.value = intensity;
    blend.uniforms.tDiffuse!.value = source.pdRenderTarget.texture;
    this.quad.material = blend;
    this.quad.render(renderer);
  }

  dispose(): void {
    this.quad.dispose();
    this.rough.dispose();
    this.fine.dispose();
  }
}
