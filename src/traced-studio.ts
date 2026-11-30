import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

/**
 * The rasteriser's studio as a tracer wants it: an equirect with its pixels on
 * the CPU, from which the tracer builds the table it importance-samples light
 * by. Plain data, so either tracer can upload it to its own device.
 *
 * Made here rather than with three-gpu-pathtracer's own helpers, which read
 * the PMREM layout three dropped in 0.187 and fail to compile against it. The
 * PMREM is now a mipmapped cube, and a mip of it is the studio blurred as a
 * surface of a given roughness would see it, which is the blur wanted: the
 * studio's light panels are small and bright, the case a path tracer converges
 * on slowest, and blurred, every ray finds some of the light.
 *
 * `blur` is a roughness, mapped to a mip the way three's own shaders map one.
 */
export function tracedStudio(
  renderer: THREE.WebGLRenderer,
  pmrem: THREE.Texture,
  blur: number,
  width = 512,
): THREE.DataTexture {
  const height = width / 2;
  const levels = Array.isArray(pmrem.mipmaps) ? pmrem.mipmaps.length : 1;
  const maxLod = Math.max(levels - 1, 0);
  const r = THREE.MathUtils.clamp(blur, 0, 1);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      envMap: { value: pmrem },
      lod: { value: maxLod * r * (2 - r) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    // The inverse of the tracers' equirectDirectionToUv, texel for texel.
    fragmentShader: /* glsl */ `
      uniform samplerCube envMap;
      uniform float lod;
      varying vec2 vUv;
      void main() {
        float theta = (vUv.x - 0.5) * 2.0 * 3.141592653589793;
        float phi = (1.0 - vUv.y) * 3.141592653589793;
        vec3 direction = vec3(sin(phi) * cos(theta), cos(phi), sin(phi) * sin(theta));
        gl_FragColor = vec4(textureLod(envMap, direction, lod).rgb, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
  // Linear values in, linear values out: no tone mapping, no encoding.
  material.toneMapped = false;

  const target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType });
  const quad = new FullScreenQuad(material);
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  quad.render(renderer);
  const pixels = new Float32Array(width * height * 4);
  renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
  renderer.setRenderTarget(previous);

  quad.dispose();
  material.dispose();
  target.dispose();

  const studio = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.FloatType);
  studio.mapping = THREE.EquirectangularReflectionMapping;
  studio.minFilter = THREE.LinearFilter;
  studio.magFilter = THREE.LinearFilter;
  studio.needsUpdate = true;
  return studio;
}
