import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** The kernel's glue as CommonJS, and the WebAssembly it loads. */
    kernel: { glue: string; wasm: string };
  }
}

/**
 * Writes a CommonJS copy of the kernel's Emscripten glue for the kernel tests.
 *
 * The published glue is an ES module, and under Node it cannot be loaded as
 * one. The same text with its closing `export default` turned into
 * `module.exports` loads with `require` and works as it does in the browser.
 * The copy is made here, from whatever version is installed, rather than
 * committed: a committed copy would drift from the `.wasm` beside it.
 */
export default function setup(project: TestProject): void {
  const require = createRequire(import.meta.url);
  const source = require.resolve('opencascade.js/dist/opencascade.wasm.js');
  const wasm = join(dirname(source), 'opencascade.wasm.wasm');

  const text = readFileSync(source, 'utf8');
  const ending = /export\s+default\s+opencascade\s*;?\s*$/;
  // Fail here, by name, rather than as a baffling syntax error in every test.
  if (!ending.test(text)) {
    throw new Error(`${source} no longer ends in "export default opencascade;"`);
  }

  const directory = join(project.config.root, 'node_modules', '.cache', 'wirecad');
  mkdirSync(directory, { recursive: true });
  const glue = join(directory, 'opencascade.wasm.cjs');
  writeFileSync(glue, text.replace(ending, 'module.exports = opencascade;\n'));

  project.provide('kernel', { glue, wasm });
}
