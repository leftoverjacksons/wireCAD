#!/usr/bin/env node
/**
 * Pictures of a design, drawn by wireCAD itself: a Vite server of this
 * checkout, headless Chromium, the design loaded as if opened from a file,
 * then framed from each direction asked for. What `wirecad look` runs, so a
 * model building by command can see what it built, not only measure it.
 *
 *   node scripts/look.mjs <design.json> <out.png> [--thumbnail <file.png>]
 *        [--at x,y,z --size mm] [--section x=47 | y<29 | z>3] [view…]
 *
 * Views: iso, rear, front, back, left, right, top, bottom. The tiles are
 * composed into one picture, each labelled with where it looks from. With
 * --thumbnail, the isometric view is also written at the size the library
 * keeps beside a design; it is always of the whole model, uncut.
 *
 * --at and --size frame a cube of that many millimetres about a point instead
 * of the whole model: a detail. --section cuts the model by a plane square to
 * an axis and hatches the solids where cut. `x=47` takes away, in each view,
 * the side the camera is on (the positive side, for a view along the plane);
 * `x<47` and `x>47` say which side is kept in every view.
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
const refuse = (message) => {
  console.error(message);
  process.exit(2);
};
const thumbnailOut = take('--thumbnail');
const atText = take('--at');
const sizeText = take('--size');
const sectionText = take('--section');
const [designFile, out, ...asked] = args;
if (designFile === undefined || out === undefined) {
  refuse('usage: look.mjs <design.json> <out.png> [--thumbnail file] [--at x,y,z --size mm] [--section x=47] [view…]');
}

let detail = null;
if (atText !== null || sizeText !== null) {
  const at = (atText ?? '').split(',').map(Number);
  const size = Number(sizeText);
  if (at.length !== 3 || !at.every(Number.isFinite)) refuse(`--at needs x,y,z in millimetres, not ${atText}`);
  if (!(size > 0)) refuse(`--size needs a size in millimetres, not ${sizeText}`);
  detail = { at, size };
}

const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
let section = null;
if (sectionText !== null) {
  const match = /^([xyz])\s*([=<>])\s*(-?\d+(?:\.\d+)?)$/i.exec(sectionText.trim());
  if (match === null) refuse(`--section needs a plane such as x=47, y<29 or z>3, not ${sectionText}`);
  section = { axis: match[1].toLowerCase(), keep: match[2], at: Number(match[3]) };
}

/**
 * The clipping plane for one view, as wireCAD takes it: the side its normal
 * points to is kept. Left to choose, it keeps the side away from the camera,
 * so the cut faces the picture.
 */
function sectionFor(view) {
  if (section === null) return null;
  const axis = AXES[section.axis];
  let keepPositive = section.keep === '>';
  if (section.keep === '=') {
    const towards = view.from.reduce((sum, value, i) => sum + value * axis[i], 0);
    keepPositive = towards < 0;
  }
  const sign = keepPositive ? 1 : -1;
  return { normal: { x: axis[0] * sign, y: axis[1] * sign, z: axis[2] * sign }, constant: -sign * section.at };
}

function labelFor(name) {
  const parts = [VIEWS[name].label];
  if (detail !== null) parts.push(`${detail.size} mm about (${detail.at.join(', ')})`);
  const plane = sectionFor(VIEWS[name]);
  if (plane !== null) {
    const kept = plane.normal.x + plane.normal.y + plane.normal.z > 0 ? '>' : '<';
    parts.push(`cut, ${section.axis} ${kept} ${section.at} kept`);
  }
  return parts.join(' · ');
}

// A cut is seen best square on, from both sides, and at a slant.
const SECTION_VIEWS = { x: ['right', 'left'], y: ['front', 'back'], z: ['top', 'bottom'] };
const views =
  asked.length > 0
    ? asked
    : section !== null
      ? ['iso', 'rear', ...SECTION_VIEWS[section.axis]]
      : ['iso', 'front', 'top', 'right'];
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
  // Wide enough that the canvas below the toolbar is wider than a tile: a
  // snapshot then crops only the sides, and a tile shows the whole height
  // framed. At 1280 it was narrower (1.29 against 1.33), and every tile lost
  // 3.5% of its height, nearly all of a detail's margin.
  const page = await browser.newPage({ viewport: { width: 1800, height: 900 }, deviceScaleFactor: 1 });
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

  const shoot = (view, size, { detail, section }) =>
    page.evaluate(
      async ({ view, size, detail, section }) => {
        const v = (a) => ({ x: a[0], y: a[1], z: a[2] });
        const viewport = window.wirecad.viewport;
        viewport.setSection(section);
        const framed =
          detail === null
            ? viewport.viewFrom(v(view.from), v(view.up))
            : viewport.viewBox(v(detail.at), detail.size, v(view.from), v(view.up), size.width / size.height);
        if (!framed) return null;
        // Two frames: occlusion is worked out on the first after the camera moves.
        for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
        return window.wirecad.snapshot(size.width, size.height);
      },
      { view: VIEWS[view], size, detail, section },
    );

  const tiles = [];
  for (const view of views) {
    const picture = await shoot(view, TILE, { detail, section: sectionFor(VIEWS[view]) });
    if (picture === null) throw new Error('There is nothing to look at: the design has no body on screen');
    tiles.push({ label: labelFor(view), picture });
  }
  if (thumbnailOut !== null) {
    // The library's picture is of the part, not of whatever was being inspected.
    const picture = await shoot('iso', THUMBNAIL, { detail: null, section: null });
    writeFileSync(thumbnailOut, Buffer.from(picture, 'base64'));
  }

  const columns = tiles.length === 1 ? 1 : 2;
  const sheet = await browser.newPage({ viewport: { width: columns * (TILE.width + 8) + 8, height: 200 } });
  await sheet.setContent(`<!doctype html><style>
      body { margin: 0; padding: 8px; background: #0b1020; display: grid; gap: 8px;
             grid-template-columns: repeat(${columns}, ${TILE.width}px); font: 15px system-ui, sans-serif; }
      figure { margin: 0; position: relative; }
      img { display: block; }
      figcaption { position: absolute; left: 8px; top: 6px; max-width: calc(100% - 28px); color: #e8ecf6; background: #0b1020cc; padding: 2px 6px; }
    </style>${tiles
      .map((t) => `<figure><img src="data:image/png;base64,${t.picture}"><figcaption>${t.label}</figcaption></figure>`)
      .join('')}`);
  await sheet.screenshot({ path: out, fullPage: true });
  if (errors.length > 0) console.error(`wireCAD reported: ${errors.join('; ')}`);
} finally {
  await browser.close();
  await server.close();
}
