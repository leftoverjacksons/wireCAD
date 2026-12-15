#!/usr/bin/env node
/**
 * Runs the `wirecad` command-line tool (src/agent/cli.ts).
 *
 * The source is TypeScript that imports its siblings as `.js`, which Node
 * cannot run as it stands, so it is bundled first with rolldown (which Vite
 * already brings) into node_modules/.cache/wirecad/, and bundled again only
 * when a source file is newer than the bundle. Vite-only imports (`?url`)
 * are stubbed: nothing here fetches the kernel by URL.
 *
 *   npm run wirecad -- help
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundle = join(root, "node_modules", ".cache", "wirecad", "cli.mjs");

function newest(directory) {
  let latest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    latest = Math.max(
      latest,
      entry.isDirectory() ? newest(path) : statSync(path).mtimeMs,
    );
  }
  return latest;
}

if (
  !existsSync(bundle) ||
  statSync(bundle).mtimeMs < newest(join(root, "src"))
) {
  const { build } = await import("rolldown");
  await build({
    input: join(root, "src", "agent", "cli.ts"),
    platform: "node",
    logLevel: "warn",
    output: { file: bundle, format: "esm" },
    plugins: [
      {
        name: "vite-url-stub",
        resolveId: (id) => (id.endsWith("?url") ? `\0url:${id}` : null),
        load: (id) => (id.startsWith("\0url:") ? 'export default "";' : null),
      },
    ],
  });
}

const run = spawnSync(process.execPath, [bundle, ...process.argv.slice(2)], {
  stdio: "inherit",
  cwd: process.cwd(),
});
process.exitCode = run.status ?? 1;
