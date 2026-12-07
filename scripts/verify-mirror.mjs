/**
 * Checks Mid Plane and Mirror from the Solid tab: a mid plane picked from a
 * face and a plane lands halfway between them; a body mirrored in a clicked
 * face shows its image beside it before Create, or joined to it; and faces
 * clicked off a solid are copied off and mirrored as one surface.
 *
 *   npm run dev
 *   npm run verify:mirror
 */
import { chromium } from 'playwright';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.SHOTS_DIR ?? null;

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

await page.evaluate(() => {
  window.__settle = async () => {
    const before = window.wirecad.solves();
    window.wirecad.solve();
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (window.wirecad.solves() <= before) continue;
      const seen = window.wirecad.solves();
      await new Promise((r) => setTimeout(r, 300));
      if (window.wirecad.solves() === seen) return;
    }
    throw new Error(`solve did not settle (pending=${window.wirecad.pending()})`);
  };
  /** Every body on screen: its kind, its volume and area off its mesh, and its X extent. */
  window.__bodies = () =>
    window.wirecad.meshes().map((mesh) => {
      const p = mesh.positions;
      const ix = mesh.indices;
      let signed = 0;
      let area = 0;
      for (let i = 0; i < ix.length; i += 3) {
        const a = ix[i] * 3;
        const b = ix[i + 1] * 3;
        const c = ix[i + 2] * 3;
        signed +=
          p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
          p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
          p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
        const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
        const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        area +=
          Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
      }
      let low = Infinity;
      let high = -Infinity;
      for (let i = 0; i < p.length; i += 3) {
        low = Math.min(low, p[i]);
        high = Math.max(high, p[i]);
      }
      return { node: mesh.nodeId, kind: mesh.kind, volume: Math.abs(signed) / 6, area, low, high };
    });
  window.__errors = () => window.wirecad.reports().filter((r) => r.error !== undefined).map((r) => r.error);
  /** A 60 × 40 × 20 block from the origin, and the XY plane it stands on. */
  window.__block = async () => {
    const { graph } = window.wirecad;
    graph.restore({ version: 1, nodes: [], edges: [] });
    graph.addNode('plane.xy', { id: 'xy' });
    graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
    graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 20 } });
    graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
    graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
    await window.__settle();
  };
  /** Where a point of the block is on screen, and whether a click there reaches the block. */
  window.__at = (point) => {
    window.wirecad.viewport.camera?.updateMatrixWorld?.();
    const at = window.wirecad.viewport.screenPositionOf(point);
    return {
      ...at,
      on: document.elementFromPoint(at.x, at.y)?.tagName ?? null,
      hit: window.wirecad.viewport.faceAt(at.x, at.y)?.body ?? null,
    };
  };
});

const dialog = page.locator('.feature-dialog');
const row = (label) =>
  dialog.locator('.feature-row').filter({ has: page.locator('.feature-label', { hasText: new RegExp(`^${label}( \\(opt\\))?$`) }) });
const tool = (name) => page.getByRole('button', { name, exact: true });

/** Clicks a point on the block, failing loudly if the click would land elsewhere. */
async function clickBlock(point, what) {
  const at = await page.evaluate((p) => window.__at(p), point);
  if (at.on !== 'CANVAS' || at.hit !== 'block/solid') {
    throw new Error(`${what} is under ${at.on}, hitting ${at.hit}`);
  }
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
}

async function settled() {
  await page.waitForTimeout(800);
  await page.evaluate(() => window.__settle());
}

// ---------------------------------------- Mid Plane: a face and a plane

await page.evaluate(() => window.__block());
await page.locator('.toolbar-tabs').getByRole('button', { name: 'Solid', exact: true }).click();
check('Mid Plane is on the Solid tab', (await tool('Mid Plane').count()) === 1, `${await tool('Mid Plane').count()}`);
await tool('Mid Plane').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await clickBlock({ x: 30, y: 20, z: 20 }, 'the block’s top');
await row('Second').locator('select').selectOption('xy/plane');
await settled();
if (shots !== null) await page.screenshot({ path: `${shots}/midplane-preview.png` });
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settled();
const mid = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'plane.mid');
  const first = node === undefined ? undefined : graph.incomingEdge(node.id, 'a');
  return {
    plane: node === undefined ? null : (window.wirecad.planes()[node.id] ?? null),
    first: first === undefined ? null : graph.getNode(first.from.node)?.type,
    second: node === undefined ? null : (graph.incomingEdge(node.id, 'b')?.from.node ?? null),
    errors: window.__errors(),
  };
});
check(
  'the top face becomes a Face Plane, and the XY plane is the second',
  mid.first === 'face.plane' && mid.second === 'xy',
  `${mid.first} · ${mid.second}`,
);
check(
  'the mid plane lies halfway up the block, level',
  mid.plane !== null &&
    Math.abs(mid.plane.origin.z - 10) < 1e-6 &&
    Math.abs(Math.abs(mid.plane.normal.z) - 1) < 1e-9,
  mid.errors[0] ?? JSON.stringify(mid.plane),
);
if (shots !== null) {
  await page.evaluate(() => window.wirecad.select(null));
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/midplane-made.png` });
}

// ---------------------------------- Mirror: the selected body, in a face

await page.evaluate(async () => {
  await window.__block();
  window.wirecad.select('block');
});
check('Mirror is on the Solid tab', (await tool('Mirror').count()) === 1, `${await tool('Mirror').count()}`);
await tool('Mirror').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
check(
  'the selected block is what it mirrors',
  (await row('Body').locator('select').inputValue()) === 'block/solid',
  await row('Body').locator('select').inputValue(),
);
check(
  'and it waits for the plane, not for faces',
  (await row('Mirror plane').locator('.feature-pick').textContent()) === 'picking…' &&
    (await row('Faces').locator('.feature-pick').textContent()) === 'pick',
  `${await row('Mirror plane').locator('.feature-pick').textContent()} / ${await row('Faces').locator('.feature-pick').textContent()}`,
);
// The face at X = 60, the near right one in the opening view.
await clickBlock({ x: 60, y: 20, z: 10 }, 'the block’s end');
await settled();
const apart = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
const describe = (bodies) =>
  bodies.map((b) => `${b.node}:${b.kind} ${b.volume.toFixed(0)} x ${b.low.toFixed(1)}–${b.high.toFixed(1)}`).join(', ');
const image = apart.bodies.find((b) => b.node !== 'block');
check(
  'it shows the image beyond that face before Create, with the block still there',
  apart.bodies.length === 2 &&
    apart.bodies.some((b) => b.node === 'block') &&
    image !== undefined &&
    Math.abs(image.volume - 48000) < 1 &&
    Math.abs(image.low - 60) < 1e-4 &&
    Math.abs(image.high - 120) < 1e-4,
  apart.errors[0] ?? describe(apart.bodies),
);
if (shots !== null) await page.screenshot({ path: `${shots}/mirror-preview.png` });

await row('Operation').locator('select').selectOption('Join');
await settled();
const joined = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
check(
  'Join makes them one body of twice the volume, in place of the block',
  joined.bodies.length === 1 &&
    Math.abs(joined.bodies[0].volume - 96000) < 1 &&
    Math.abs(joined.bodies[0].low) < 1e-4 &&
    Math.abs(joined.bodies[0].high - 120) < 1e-4,
  joined.errors[0] ?? describe(joined.bodies),
);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settled();
const listed = await page.evaluate(() =>
  [...document.querySelectorAll('#structure .structure-row')].map((r) => r.querySelector('.structure-name')?.textContent),
);
check('the joined body is still the Block', listed.join() === 'Block', listed.join());
if (shots !== null) {
  await page.evaluate(() => window.wirecad.select(null));
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/mirror-joined.png` });
}

// ------------------------------------------ Mirror: faces, clicked off it

await page.evaluate(async () => {
  await window.__block();
  window.wirecad.select(null);
  // The plane to mirror in, made beforehand: the YZ plane through the origin.
  window.wirecad.graph.addNode('plane.yz', { id: 'yz' });
  await window.__settle();
});
await tool('Mirror').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await row('Mirror plane').locator('select').selectOption('yz/plane');
await row('Faces').locator('.feature-pick').click();
await clickBlock({ x: 30, y: 20, z: 20 }, 'the block’s top');
await clickBlock({ x: 60, y: 20, z: 10 }, 'the block’s end');
check('both faces are taken', (await row('Faces').locator('.feature-chip').textContent()) === '2 faces', await row('Faces').locator('.feature-chip').textContent());
await settled();
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settled();
const faces = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'solid.mirror');
  return {
    feeds: node === undefined ? [] : graph.incomingEdges(node.id).map((e) => `${e.to.port}←${graph.getNode(e.from.node)?.type}`).sort(),
    bodies: window.__bodies(),
    errors: window.__errors(),
  };
});
check(
  'each face is copied off and wired into a slot of its own',
  faces.feeds.join() === 'face1←surface.copyface,face2←surface.copyface,plane←plane.yz',
  faces.feeds.join(),
);
const sheet = faces.bodies.find((b) => b.kind === 'sheet');
check(
  'the two mirror as one surface on the far side of the YZ plane, beside the block',
  faces.bodies.length === 2 &&
    sheet !== undefined &&
    Math.abs(sheet.area - (2400 + 800)) < 1 &&
    Math.abs(sheet.low + 60) < 1e-4 &&
    Math.abs(sheet.high) < 1e-4,
  faces.errors[0] ?? describe(faces.bodies) + ` area ${sheet?.area.toFixed(1)}`,
);
if (shots !== null) {
  await page.evaluate(() => window.wirecad.select(null));
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/mirror-faces.png` });
}

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
