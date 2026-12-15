#!/usr/bin/env node
/**
 * Pictures of a design, drawn by wireCAD itself: a Vite server of this
 * checkout, headless Chromium, the design loaded as if opened from a file,
 * then framed from each direction asked for. What `wirecad look` runs, so a
 * model building by command can see what it built, not only measure it.
 *
 *   node scripts/look.mjs <design.json> <out.png> [--thumbnail <file.png>] [view…]
 *
 * Views: iso, rear, front, back, left, right, top, bottom. The tiles are
 * composed into one picture, each labelled with where it looks from. With
 * --thumbnail, the isometric view is also written at the size the library
 * keeps beside a design.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWS = {
  iso: { from: [1, -1, 1], up: [0, 0, 1], label: 'Isometric, from +X −Y +Z' },
  rear: { from: [-1, 1, 1], up: [0, 0, 1], label: 'Isometric, from −X +Y +Z' },
  front: { from: [0, -1, 0], up: [0, 0, 1], label: 'Front, from −Y (X right, Z up)' },
  back: { from: [0, 1, 0], up: [0, 0, 1], label: 'Back, from +Y (X left, Z up)' },
  right: { from: [1, 0, 0], up: [0, 0, 1], label: 'Right, from +X (Y right, Z up)' },
  left: { from: [-1, 0, 0], up: [0, 0, 1], label: 'Left, from −X (Y left, Z up)' },
  top: { from: [0, 0, 1], up: [0, 1, 0], label: 'Top, from +Z (X right, Y up)' },
  bottom: { from: [0, 0, -1], up: [0, 1, 0], label: 'Bottom, from −Z (X left, Y up)' },
};
const TILE = { width: 640, height: 480 };
const THUMBNAIL = { width: 320, height: 200 };

const args = process.argv.slice(2);
const take = (flag) => {
  const at = args.indexOf(flag);
  if (at < 0) return null;
  const [, value] = args.splice(at, 2);
  return value;
};
const thumbnailOut = take('--thumbnail');
const [designFile, out, ...asked] = args;
if (designFile === undefined || out === undefined) {
  console.error('usage: look.mjs <design.json> <out.png> [--thumbnail file] [view…]');
  process.exit(2);
}
const views = asked.length > 0 ? asked : ['iso', 'front', 'top', 'right'];
const unknown = views.filter((view) => !(view in VIEWS));
if (unknown.length > 0) {
  console.error(`No view ${unknown.join(', ')}: there are ${Object.keys(VIEWS).join(', ')}`);
  process.exit(2);
}
const text = readFileSync(designFile, 'utf8');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createServer } = await import('vite');
const { chromium } = await import('playwright');

const server = await createServer({ root, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch(
  process.env.CHROMIUM_PATH === undefined ? {} : { executablePath: process.env.CHROMIUM_PATH },
);
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });

  const refusal = await page.evaluate((design) => {
    // The whole height to the view: the node editor is no use in a picture.
    document.querySelector('main').style.gridTemplateRows = '1fr 0px 0px';
    window.wirecad.viewport.setDatumsShown(false);
    return window.wirecad.load(design);
  }, text);
  if (refusal !== null) throw new Error(`wireCAD would not open it: ${refusal}`);
  await page.evaluate(async () => {
    const before = window.wirecad.solves();
    window.wirecad.solve();
    for (let i = 0; i < 600; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (window.wirecad.solves() <= before || window.wirecad.pending()) continue;
      const seen = window.wirecad.solves();
      await new Promise((r) => setTimeout(r, 300));
      if (window.wirecad.solves() === seen && !window.wirecad.pending()) return;
    }
    throw new Error('the design did not finish evaluating');
  });

  const shoot = (view, size) =>
    page.evaluate(
      async ({ view, size }) => {
        const v = (a) => ({ x: a[0], y: a[1], z: a[2] });
        if (!window.wirecad.viewport.viewFrom(v(view.from), v(view.up))) return null;
        // Two frames: occlusion is worked out on the first after the camera moves.
        for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
        return window.wirecad.snapshot(size.width, size.height);
      },
      { view: VIEWS[view], size },
    );

  const tiles = [];
  for (const view of views) {
    const picture = await shoot(view, TILE);
    if (picture === null) throw new Error('There is nothing to look at: the design has no body on screen');
    tiles.push({ label: VIEWS[view].label, picture });
  }
  if (thumbnailOut !== null) {
    const picture = await shoot('iso', THUMBNAIL);
    writeFileSync(thumbnailOut, Buffer.from(picture, 'base64'));
  }

  const columns = tiles.length === 1 ? 1 : 2;
  const sheet = await browser.newPage({ viewport: { width: columns * (TILE.width + 8) + 8, height: 200 } });
  await sheet.setContent(`<!doctype html><style>
      body { margin: 0; padding: 8px; background: #0b1020; display: grid; gap: 8px;
             grid-template-columns: repeat(${columns}, ${TILE.width}px); font: 15px system-ui, sans-serif; }
      figure { margin: 0; position: relative; }
      img { display: block; }
      figcaption { position: absolute; left: 8px; top: 6px; color: #e8ecf6; background: #0b1020cc; padding: 2px 6px; }
    </style>${tiles
      .map((t) => `<figure><img src="data:image/png;base64,${t.picture}"><figcaption>${t.label}</figcaption></figure>`)
      .join('')}`);
  await sheet.screenshot({ path: out, fullPage: true });
  if (errors.length > 0) console.error(`wireCAD reported: ${errors.join('; ')}`);
} finally {
  await browser.close();
  await server.close();
}
