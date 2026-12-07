/**
 * Checks Thicken from the Surface tab: a selected surface is grown into a
 * solid, either way, previewed before Create and replacing the sheet after;
 * and a face of a solid clicked while it waits is copied off and thickened.
 *
 *   npm run dev
 *   npm run verify:thicken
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
  /** Every body on screen: its kind, its volume measured off its mesh, and its height. */
  window.__bodies = () =>
    window.wirecad.meshes().map((mesh) => {
      const p = mesh.positions;
      const ix = mesh.indices;
      let signed = 0;
      for (let i = 0; i < ix.length; i += 3) {
        const a = ix[i] * 3;
        const b = ix[i + 1] * 3;
        const c = ix[i + 2] * 3;
        signed +=
          p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
          p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
          p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
      }
      let low = Infinity;
      let high = -Infinity;
      for (let i = 2; i < p.length; i += 3) {
        low = Math.min(low, p[i]);
        high = Math.max(high, p[i]);
      }
      return { node: mesh.nodeId, kind: mesh.kind, volume: Math.abs(signed) / 6, low, high };
    });
  window.__errors = () => window.wirecad.reports().filter((r) => r.error !== undefined).map((r) => r.error);
});

const dialog = page.locator('.feature-dialog');
const openTab = (name) => page.locator('.toolbar-tabs').getByRole('button', { name, exact: true }).click();
const row = (label) => dialog.locator('.feature-row', { hasText: label });

// ------------------------------------------------ a surface, selected first

// An L swept 10 up as a surface, drawn 40 along X then 20 along Y: it faces
// into its bend, so its back is the outside of the corner.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.constrained', {
    id: 'curve',
    inputs: { points: [0, 0, 40, 0, 40, 20], entities: [['line', 0, 1], ['line', 1, 2]], constraints: [], dims: [] },
  });
  graph.addNode('solid.extrude', { id: 'wall', label: 'Wall', inputs: { distance: 10, operation: 'New surface' } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'curve', port: 'plane' });
  graph.connect({ node: 'curve', port: 'profile' }, { node: 'wall', port: 'profile' });
  window.wirecad.select('wall');
  await window.__settle();
});

await openTab('Surface');
const button = page.getByRole('button', { name: 'Thicken', exact: true });
check('Thicken is on the Surface tab', (await button.count()) === 1, `${await button.count()} buttons`);
await button.click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
const taken = await row('Surface or face').locator('select').inputValue();
check('the selected surface is what it thickens', taken !== '', JSON.stringify(taken));

await row('Thickness').locator('input.feature-number').fill('2');
await row('Thickness').locator('input.feature-number').press('Enter');
await row('Direction').locator('select').selectOption('Back');
await page.waitForTimeout(1500);
await page.evaluate(() => window.__settle());
const previewed = await page.evaluate(() => window.__bodies());
const preview = previewed.find((b) => b.kind === 'solid');
check(
  'it shows the solid before Create',
  preview !== undefined && Math.abs(preview.volume - 1240) < 1,
  JSON.stringify(previewed.map((b) => `${b.kind} ${b.volume.toFixed(1)}`)),
);
if (shots !== null) await page.screenshot({ path: `${shots}/thicken-preview.png` });

await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
const made = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  return {
    bodies: window.__bodies(),
    errors: window.__errors(),
    listed: [...document.querySelectorAll('#structure .structure-row')].map(
      (r) => `${r.querySelector('.structure-name')?.textContent}:${r.querySelector('.structure-kind')?.textContent}`,
    ),
  };
});
// Behind it, the outside of the corner: the walls keep their lengths and the
// mitre adds a 2 × 2 square, (60 × 2 + 4) × 10.
check(
  'Back grows it outside the bend, into one solid and nothing else',
  made.bodies.length === 1 && made.bodies[0].kind === 'solid' && Math.abs(made.bodies[0].volume - 1240) < 1,
  made.errors[0] ?? JSON.stringify(made.bodies.map((b) => `${b.kind} ${b.volume.toFixed(1)}`)),
);
check(
  'it is the same body, now a solid',
  made.listed.length === 1 && made.listed[0] === 'Wall:Body',
  made.listed.join(', '),
);
if (shots !== null) await page.screenshot({ path: `${shots}/thicken-made.png` });

// ---------------------------------------------- a face of a solid, clicked

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 20 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  window.wirecad.select('block');
  await window.__settle();
});
await openTab('Surface');
await page.getByRole('button', { name: 'Thicken', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
const waiting = await row('Surface or face').locator('select').inputValue();
check('a selected solid is not taken as the surface', waiting === '', JSON.stringify(waiting));

const top = await page.evaluate(() => {
  const at = window.wirecad.viewport.screenPositionOf({ x: 30, y: 20, z: 20 });
  return {
    ...at,
    on: document.elementFromPoint(at.x, at.y)?.tagName ?? null,
    hit: window.wirecad.viewport.faceAt(at.x, at.y)?.body ?? null,
  };
});
if (top.on !== 'CANVAS' || top.hit !== 'block/solid') {
  throw new Error(`the block's top is under ${top.on}, hitting ${top.hit}`);
}
await page.mouse.click(top.x, top.y);
await page.waitForTimeout(500);
await row('Thickness').locator('input.feature-number').fill('2');
await row('Thickness').locator('input.feature-number').press('Enter');
await page.waitForTimeout(500);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
const plate = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const { graph } = window.wirecad;
  const thick = graph.allNodes().find((n) => n.type === 'surface.thicken');
  const feed = thick === undefined ? undefined : graph.incomingEdge(thick.id, 'surface');
  const copy = feed === undefined ? undefined : graph.getNode(feed.from.node);
  return {
    chain: `${copy?.type ?? '?'} → ${thick?.type ?? '?'}`,
    body: window.__bodies().find((b) => b.node === thick?.id) ?? null,
    others: window.__bodies().filter((b) => b.node !== thick?.id).map((b) => `${b.node}:${b.kind}`),
    errors: window.__errors(),
  };
});
check(
  'clicking its top copies the face off and thickens the copy',
  plate.chain === 'surface.copyface → surface.thicken',
  plate.chain,
);
check(
  'into a plate standing on the block, which stays',
  plate.body !== null &&
    Math.abs(plate.body.volume - 60 * 40 * 2) < 1 &&
    Math.abs(plate.body.low - 20) < 1e-6 &&
    Math.abs(plate.body.high - 22) < 1e-6 &&
    plate.others.join() === 'block:solid',
  plate.errors[0] ??
    `${plate.body?.volume.toFixed(1)} mm3 · z ${plate.body?.low}–${plate.body?.high} · others ${plate.others.join()}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/thicken-face.png` });

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
