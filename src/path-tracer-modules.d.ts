// The package ships this converter without a declaration. Only what is used.
declare module 'three-gpu-pathtracer/src/utils/CubeToEquirectGenerator.js' {
  import type { CubeTexture, DataTexture, WebGLRenderer } from 'three';
  export class CubeToEquirectGenerator {
    constructor(renderer: WebGLRenderer);
    generate(source: CubeTexture, width?: number | null, height?: number | null): DataTexture;
  }
}
