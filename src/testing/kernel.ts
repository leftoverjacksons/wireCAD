import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { inject } from 'vitest';
import type { OpenCascadeInstance } from '../geometry/kernel.js';

const KEY = Symbol.for('wirecad.kernel');
type Holder = { [KEY]?: Promise<OpenCascadeInstance> };

/**
 * The real kernel, for tests that evaluate geometry.
 *
 * Only for files matching `*.kernel.test.ts`, whose project writes the glue
 * (see `kernel-setup.ts`) and runs every such file in one worker without
 * isolation. The instance is kept on the global object, so the second or two
 * it takes to start is spent once per run rather than once per file.
 *
 * The glue is given the WebAssembly's bytes: left to fetch them itself, it
 * fails under Node.
 */
export function loadTestKernel(): Promise<OpenCascadeInstance> {
  const holder = globalThis as Holder;
  holder[KEY] ??= (async () => {
    const { glue, wasm } = inject('kernel');
    const factory = createRequire(import.meta.url)(glue) as (
      options: { wasmBinary: Uint8Array },
    ) => Promise<OpenCascadeInstance>;
    return factory({ wasmBinary: readFileSync(wasm) });
  })();
  return holder[KEY];
}
