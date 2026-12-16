/**
 * Checks Rectangular Pattern and Circular Pattern from the Solid tab: a
 * selected pin repeated two by two shows its copies before Create, and cut
 * from a plate leaves the plate with four holes and the pin gone; a bolt
 * circle cut from a disc about the Z axis; and copies turned about a face
 * clicked for the axis plane, round the middle of that face.
 *
 *   npm run dev
 *   npm run verify:pattern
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
/** Within `percent` of `expected`: a mesh's volume is its facets', a little short of a curved body's. */
const near = (actual, expected, percent) => Math.abs(actual - expected) <= (Math.abs(expected) * percent) / 100;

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
  /** Every body drawn: its node, its volume off its mesh, and its extent. */
  window.__bodies = () =>
    window.wirecad.meshes().filter((m) => m.kind !== 'sketch').map((mesh) => {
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
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], p[i + k]);
          max[k] = Math.max(max[k], p[i + k]);
        }
      }
      return { node: mesh.nodeId, volume: Math.abs(signed) / 6, min, max };
    });
  window.__errors = () => window.wirecad.reports().filter((r) => r.error !== undefined).map((r) => r.error);
  /**
   * A fresh document of cylinders and an XY plane. Each is [id, label,
   * radius, height, u, v]: a circle on the XY plane extruded upwards.
   */
  window.__pins = async (pins) => {
    const { graph } = window.wirecad;
    graph.restore({ version: 1, nodes: [], edges: [] });
    graph.addNode('plane.xy', { id: 'xy' });
    for (const [id, label, radius, height, u, v] of pins) {
      graph.addNode('sketch.circle', { id: `${id}Circle`, inputs: { radius, u, v } });
      graph.addNode('solid.extrude', { id, label, inputs: { distance: height } });
      graph.connect({ node: 'xy', port: 'plane' }, { node: `${id}Circle`, port: 'plane' });
      graph.connect({ node: `${id}Circle`, port: 'profile' }, { node: id, port: 'profile' });
    }
    await window.__settle();
  };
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
const describe = (bodies) =>
  bodies
    .map((b) => `${b.node} ${b.volume.toFixed(0)} [${b.min.map((v) => v.toFixed(3))}]–[${b.max.map((v) => v.toFixed(3))}]`)
    .join(', ');

/** Clicks a point on a body, failing loudly if the click would land elsewhere. */
async function clickBody(point, body, what) {
  const at = await page.evaluate((p) => window.__at(p), point);
  if (at.on !== 'CANVAS' || at.hit !== body) throw new Error(`${what} is under ${at.on}, hitting ${at.hit}`);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
}

async function settled() {
  await page.waitForTimeout(800);
  await page.evaluate(() => window.__settle());
}

async function shot(name) {
  if (shots === null) return;
  await page.evaluate(() => window.wirecad.select(null));
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

const PIN = Math.PI * 25 * 10;

// ------------------------------- Rectangular: four holes from one pin

await page.evaluate(async () => {
  await window.__pins([['pin', 'Pin', 5, 10, 10, 10]]);
  const { graph } = window.wirecad;
  graph.addNode('sketch.rectangle', { id: 'plateRect', inputs: { width: 80, height: 60 } });
  graph.addNode('solid.extrude', { id: 'plate', label: 'Plate', inputs: { distance: 10 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'plateRect', port: 'plane' });
  graph.connect({ node: 'plateRect', port: 'profile' }, { node: 'plate', port: 'profile' });
  await window.__settle();
  window.wirecad.select('pin');
});
await page.locator('.toolbar-tabs').getByRole('button', { name: 'Solid', exact: true }).click();
check(
  'both patterns are on the Solid tab',
  (await tool('Rectangular Pattern').count()) === 1 && (await tool('Circular Pattern').count()) === 1,
  `${await tool('Rectangular Pattern').count()} / ${await tool('Circular Pattern').count()}`,
);
await tool('Rectangular Pattern').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
check(
  'the selected pin is what it repeats',
  (await row('Body').locator('select').inputValue()) === 'pin/solid',
  await row('Body').locator('select').inputValue(),
);
await row('X spacing').locator('input').fill('60');
await row('Y count').locator('input').fill('2');
await row('Y spacing').locator('input').fill('40');
await settled();
const copies = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
const grid = copies.bodies.find((b) => b.node !== 'plate');
check(
  'before Create, four pins stand on the plate, and the pin is not drawn twice',
  copies.bodies.length === 2 &&
    grid !== undefined &&
    near(grid.volume, 4 * PIN, 1) &&
    Math.abs(grid.min[0] - 5) < 0.05 &&
    Math.abs(grid.max[0] - 75) < 0.05 &&
    Math.abs(grid.max[1] - 55) < 0.05,
  copies.errors[0] ?? describe(copies.bodies),
);
await shot('pattern-pins');

await row('Target body').locator('select').selectOption('plate/solid');
await row('Operation').locator('select').selectOption('Cut');
await settled();
const cut = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
check(
  'Cut leaves the plate alone on screen, four holes lighter',
  cut.bodies.length === 1 && near(cut.bodies[0].volume, 48000 - 4 * PIN, 0.1),
  cut.errors[0] ?? describe(cut.bodies),
);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settled();
const made = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'solid.pattern');
  return {
    inputs: node === undefined ? null : graph.inputValue(node.id, 'yCount'),
    feeds: node === undefined ? [] : graph.incomingEdges(node.id).map((e) => `${e.to.port}←${e.from.node}`).sort(),
    listed: [...document.querySelectorAll('#structure .structure-row')].map((r) => r.querySelector('.structure-name')?.textContent),
  };
});
check(
  'the pattern reads the pin and cuts the plate, which is still the Plate',
  made.feeds.join() === 'body←pin,target←plate' && made.inputs === 2 && made.listed.join() === 'Plate',
  `${made.feeds.join()} · ${made.listed.join()}`,
);
await shot('pattern-plate');

// --------------------------------- Circular: a bolt circle in a disc

await page.evaluate(async () => {
  await window.__pins([
    ['disc', 'Disc', 30, 5, 0, 0],
    ['bolt', 'Bolt', 3, 5, 20, 0],
  ]);
  window.wirecad.select('bolt');
});
await tool('Circular Pattern').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await row('Count').locator('input').fill('6');
await row('Target body').locator('select').selectOption('disc/solid');
await row('Operation').locator('select').selectOption('Cut');
await settled();
const disc = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
const DISC = Math.PI * 900 * 5 - 6 * Math.PI * 9 * 5;
check(
  'six holes about the Z axis, cut from the disc',
  disc.bodies.length === 1 && near(disc.bodies[0].volume, DISC, 0.5),
  disc.errors[0] ?? `${describe(disc.bodies)} of ${DISC.toFixed(0)}`,
);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settled();
await shot('pattern-disc');

// ------------------------------ Circular: about a face clicked for it

await page.evaluate(async () => {
  await window.__pins([
    ['boss', 'Boss', 10, 5, 50, 0],
    ['peg', 'Peg', 2, 5, 65, 0],
  ]);
  window.wirecad.select('peg');
});
await tool('Circular Pattern').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await row('Axis').locator('select').selectOption('Plane normal');
await row('Axis plane').locator('.feature-pick').click();
await clickBody({ x: 50, y: 0, z: 5 }, 'boss/solid', 'the boss’s top');
await settled();
const ring = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
const pegs = ring.bodies.find((b) => b.node !== 'boss');
check(
  'four pegs turned about the middle of the boss’s top, beside it',
  ring.bodies.length === 2 &&
    pegs !== undefined &&
    Math.abs(pegs.min[0] - 33) < 0.05 &&
    Math.abs(pegs.max[0] - 67) < 0.05 &&
    Math.abs(pegs.min[1] + 17) < 0.05 &&
    Math.abs(pegs.max[1] - 17) < 0.05,
  ring.errors[0] ?? describe(ring.bodies),
);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settled();
const axis = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'solid.circularpattern');
  const edge = node === undefined ? undefined : graph.incomingEdge(node.id, 'plane');
  return edge === undefined ? null : graph.getNode(edge.from.node)?.type;
});
check('the face clicked became a Face Plane on the boss', axis === 'face.plane', String(axis));
await shot('pattern-ring');

check('no page errors', pageErrors.length === 0, pageErrors.join(' | ') || 'none');
await browser.close();
console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
