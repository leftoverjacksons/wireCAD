/**
 * Checks Revolve from the Solid and Surface tabs: a sketch with a line drawn
 * beside its outline turns about that line, the preview follows the angle,
 * an axis out of the sketch's plane is refused in the dialog, and an arc
 * beside its axis line becomes a surface.
 *
 *   npm run dev
 *   npm run verify:revolve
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
/** Within `percent` of `expected`: meshes are facetted, so a little under a true curve. */
const near = (value, expected, percent) => Math.abs(value - expected) <= (Math.abs(expected) * percent) / 100;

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
  /** A body's volume and area, off its mesh. */
  window.__measure = (mesh) => {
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
      area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return { kind: mesh.kind, volume: Math.abs(signed) / 6, area };
  };
  window.__body = (id) => {
    const mesh = window.wirecad.meshes().find((entry) => entry.nodeId === id);
    return mesh === undefined ? null : window.__measure(mesh);
  };
  /** A sketch on XY of the given points and entities, and nothing else. */
  window.__sketch = async (points, entities) => {
    const { graph } = window.wirecad;
    graph.restore({ version: 1, nodes: [], edges: [] });
    graph.addNode('sketch.constrained', { id: 'sk', label: 'Section', inputs: { points, entities, constraints: [], dims: [] } });
    await window.__settle();
    window.wirecad.select('sk');
  };
});

const dialog = page.locator('.feature-dialog');
const row = (label) =>
  dialog.locator('.feature-row').filter({ has: page.locator('.feature-label', { hasText: new RegExp(`^${label}( \\(opt\\)| \\(auto\\))?$`) }) });
const tab = (name) => page.locator('.toolbar-tabs').getByRole('button', { name, exact: true });
const tool = (name) => page.getByRole('button', { name, exact: true });
const settle = () => page.evaluate(() => window.__settle());
const preview = () => page.evaluate(() => window.__body(window.wirecad.dialog.previewNodeId));

// ---------------------------------------- a ring, about a line in the sketch

// The rectangle x 5…15, y 0…20, and a line up the Y axis beside it.
await page.evaluate(() =>
  window.__sketch(
    [5, 0, 15, 0, 15, 20, 5, 20, 0, -5, 0, 30],
    [['line', 0, 1], ['line', 1, 2], ['line', 2, 3], ['line', 3, 0], ['line', 4, 5]],
  ),
);
const RING = Math.PI * (15 ** 2 - 5 ** 2) * 20;

await tab('Solid').click();
check('Revolve is on the Solid tab', (await tool('Revolve').count()) === 1, `${await tool('Revolve').count()}`);
await tool('Revolve').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await settle();
const axisChoice = await row('Axis').locator('select').inputValue();
check('the axis starts as the line drawn in the sketch', axisChoice === 'Line in sketch', axisChoice);
let shown = await preview();
check(
  'the preview is the rectangle turned all the way round the line: a ring',
  shown !== null && shown.kind === 'solid' && near(shown.volume, RING, 1.5),
  `${shown?.volume.toFixed(0)} mm³ of ${RING.toFixed(0)}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/revolve-ring.png` });

await row('Angle').locator('input').fill('180');
await settle();
shown = await preview();
check(
  'half the angle, half the ring',
  shown !== null && near(shown.volume, RING / 2, 1.5),
  `${shown?.volume.toFixed(0)} mm³ of ${(RING / 2).toFixed(0)}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/revolve-half.png` });

await row('Axis').locator('select').selectOption('Z axis');
await settle();
const refused = await page.evaluate(() =>
  window.wirecad.reports().find((r) => r.nodeId === window.wirecad.dialog.previewNodeId)?.error ?? null,
);
const said = (await dialog.textContent()) ?? '';
check(
  'an axis square to the sketch is refused, and the dialog says why',
  refused !== null && /does not lie along/.test(refused) && said.includes('does not lie along'),
  refused ?? 'no error',
);

if (shots !== null) await page.screenshot({ path: `${shots}/revolve-refused.png` });

await row('Axis').locator('select').selectOption('Line in sketch');
await settle();
const cleared = await dialog.locator('.feature-message.is-problem').count();
check('and the problem goes once the axis is one it can turn about', cleared === 0, `${cleared} problems shown`);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settle();
const made = await page.evaluate(() => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.revolve');
  return node === undefined
    ? null
    : { id: node.id, angle: node.inputs.angle, axis: node.inputs.axis, body: window.__body(node.id) };
});
check(
  'Create keeps it: half a ring, about the line',
  made !== null && made.angle === 180 && made.axis === 'Line in sketch' && near(made.body?.volume ?? 0, RING / 2, 1.5),
  JSON.stringify(made && { ...made, body: made.body?.volume.toFixed(0) }),
);
if (shots !== null) await page.screenshot({ path: `${shots}/revolve-made.png` });

// ---------------------------------------- a surface, from an arc beside its axis

// A quarter circle of radius 10 about the origin, and the axis line through it.
await page.evaluate(() =>
  window.__sketch(
    [0, 0, 10, 0, 0, 10, 0, -20, 0, 20],
    [['arc', 0, 1, 2], ['line', 3, 4]],
  ),
);
await tab('Surface').click();
check('Revolve Surface is on the Surface tab', (await tool('Revolve Surface').count()) === 1, `${await tool('Revolve Surface').count()}`);
await tool('Revolve Surface').click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await settle();
check('it has no target to combine with', (await row('Target body').count()) === 0, `${await row('Target body').count()} rows`);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await settle();
const dome = await page.evaluate(() => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.revolve');
  return node === undefined ? null : window.__body(node.id);
});
const HEMISPHERE = 2 * Math.PI * 100;
check(
  'the arc turns into a dome, a surface, and the axis line is not swept',
  dome !== null && dome.kind === 'sheet' && near(dome.area, HEMISPHERE, 1.5),
  `${dome?.kind} ${dome?.area.toFixed(0)} mm² of ${HEMISPHERE.toFixed(0)}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/revolve-dome.png` });

console.log(pageErrors.length === 0 ? 'no page errors' : `page errors: ${pageErrors.join(' | ')}`);
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
