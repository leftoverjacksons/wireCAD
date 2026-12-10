/**
 * Checks Union taking several tools from its dialog, clicked one after
 * another in the view; and that, rolled back anywhere in the result, the
 * Structure panel lists exactly the bodies drawn as the model there.
 *
 *   npm run dev
 *   npm run verify:combine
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
  window.__volumes = () =>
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
      return { body: mesh.body, volume: Math.abs(signed) / 6 };
    });
  window.__errors = () => window.wirecad.reports().filter((r) => r.error !== undefined).map((r) => r.error);
  /** The bodies drawn as the model: on screen, not outlined, and not sketches. */
  window.__model = () => {
    const outlined = new Set(window.wirecad.outlined());
    const solids = new Set(window.wirecad.meshes().filter((m) => m.kind !== 'sketch').map((m) => m.body));
    return window.wirecad.bodies().filter((b) => solids.has(b) && !outlined.has(b)).sort();
  };
  window.__listed = () =>
    [...document.querySelectorAll('#structure .structure-row')].map((r) => r.dataset.body).sort();
});

// A 60 × 40 × 10 plate and three 10 mm blocks standing on it, apart.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  const solid = (id, label, width, height, u, v, z, depth) => {
    graph.addNode('plane.offset', { id: `${id}Plane`, inputs: { distance: z } });
    graph.connect({ node: 'xy', port: 'plane' }, { node: `${id}Plane`, port: 'plane' });
    graph.addNode('sketch.rectangle', { id: `${id}Rect`, inputs: { width, height, u, v } });
    graph.connect({ node: `${id}Plane`, port: 'plane' }, { node: `${id}Rect`, port: 'plane' });
    graph.addNode('solid.extrude', { id, label, inputs: { distance: depth } });
    graph.connect({ node: `${id}Rect`, port: 'profile' }, { node: id, port: 'profile' });
  };
  solid('plate', 'Plate', 60, 40, 0, 0, 0, 10);
  solid('a', 'A', 10, 10, 5, 15, 10, 10);
  solid('b', 'B', 10, 10, 25, 15, 10, 10);
  solid('c', 'C', 10, 10, 45, 15, 10, 10);
  window.wirecad.select('plate');
  await window.__settle();
});

const dialog = page.locator('.feature-dialog');
const row = (label) =>
  dialog.locator('.feature-row').filter({ has: page.locator('.feature-label', { hasText: new RegExp(`^${label}$`) }) });

await page.locator('.toolbar-tabs').getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Union', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });

// Asked for a body, the view lights bodies, not faces: the base taken from
// the selection, the body under the pointer, and each body once clicked.
{
  const before = await page.evaluate(() => window.wirecad.viewport.tintsShown());
  check(
    'the base taken from the selection is lit whole',
    before.picked.includes('plate/solid') && before.faces.length === 0,
    JSON.stringify(before),
  );
  const at = await page.evaluate(() => window.wirecad.viewport.screenPositionOf({ x: 10, y: 20, z: 20 }));
  await page.mouse.move(at.x - 3, at.y - 3);
  await page.mouse.move(at.x, at.y, { steps: 2 });
  await page.waitForTimeout(200);
  const hover = await page.evaluate(() => ({
    hovered: window.wirecad.viewport.hoveredBodyShown(),
    tints: window.wirecad.viewport.tintsShown(),
  }));
  check(
    'hovering a block while Tools waits lights the whole block',
    hover.hovered === 'a/solid' && hover.tints.picked.includes('a/solid') && hover.tints.faces.length === 0,
    JSON.stringify(hover),
  );
  if (shots !== null) await page.screenshot({ path: `${shots}/union-hover.png` });
}

for (const [id, centre] of [['a', { x: 10, y: 20, z: 20 }], ['b', { x: 30, y: 20, z: 20 }], ['c', { x: 50, y: 20, z: 20 }]]) {
  const at = await page.evaluate((p) => {
    const s = window.wirecad.viewport.screenPositionOf(p);
    return { ...s, on: document.elementFromPoint(s.x, s.y)?.tagName ?? null, hit: window.wirecad.viewport.faceAt(s.x, s.y)?.body ?? null };
  }, centre);
  if (at.on !== 'CANVAS' || at.hit !== `${id}/solid`) throw new Error(`block ${id}'s top is under ${at.on}, hitting ${at.hit}`);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
  const tints = await page.evaluate(() => window.wirecad.viewport.tintsShown());
  if (shots !== null && id === 'a') await page.screenshot({ path: `${shots}/union-first-tool.png` });
  if (id === 'a') {
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__settle());
    const plate = await page.evaluate(() => window.wirecad.viewport.screenPositionOf({ x: 30, y: 5, z: 10 }));
    await page.mouse.move(plate.x - 3, plate.y);
    await page.mouse.move(plate.x, plate.y, { steps: 2 });
    await page.waitForTimeout(200);
    const over = await page.evaluate((p) => ({
      hit: window.wirecad.viewport.faceAt(p.x, p.y)?.nodeId ?? null,
      hovered: window.wirecad.viewport.hoveredBodyShown(),
    }), plate);
    check(
      'the preview under the pointer is not lit, since a click there is refused',
      over.hit !== null && over.hit.startsWith('n') && over.hovered === null,
      JSON.stringify(over),
    );
  }
  if (tints.faces.length > 0) throw new Error(`clicking block ${id} for a tool lit a face: ${tints.faces}`);
}
check('no click on a tool lit a face of it', true, 'faces stayed unlit');
const chip = await row('Tools').locator('.feature-chip').textContent();
check('three blocks clicked are three tools', chip === '3 bodies', chip);
await page.waitForTimeout(800);
await page.evaluate(() => window.__settle());
if (shots !== null) await page.screenshot({ path: `${shots}/union-preview.png` });
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);

const made = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const { graph } = window.wirecad;
  const union = graph.allNodes().find((n) => n.type === 'solid.union');
  return {
    union: union?.id ?? null,
    feeds: union === undefined ? [] : graph.incomingEdges(union.id).map((e) => `${e.to.port}←${e.from.node}`).sort(),
    volumes: window.__volumes(),
    listed: [...document.querySelectorAll('#structure .structure-row .structure-name')].map((n) => n.textContent),
    errors: window.__errors(),
  };
});
check(
  'one Union takes the plate as base and the three blocks as tools',
  made.feeds.join() === 'base←plate,tool2←b,tool3←c,tool←a',
  made.feeds.join(),
);
check(
  'into one body of the plate and three blocks, listed as the plate',
  made.volumes.length === 1 && Math.abs(made.volumes[0].volume - 27000) < 1 && made.listed.join() === 'Plate',
  made.errors[0] ?? `${JSON.stringify(made.volumes)} · ${made.listed.join()}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/union-made.png` });

// --------------------------------------- the structure, rolled back

// What each point in the history had: the plate came first, then the blocks
// one by one, then the union. A block made after the marker, and used only by
// the union after it, had not happened yet.
const expected = new Map([
  ['plate', ['plate/solid']],
  ['a', ['a/solid', 'plate/solid']],
  ['c', ['a/solid', 'b/solid', 'c/solid', 'plate/solid']],
  [made.union, [`${made.union}/result`]],
  [null, [`${made.union}/result`]],
]);
for (const [marker, wanted] of expected) {
  const seen = await page.evaluate(async (m) => {
    window.wirecad.rollBack(m);
    await window.__settle();
    return { model: window.__model(), listed: window.__listed() };
  }, marker);
  check(
    `rolled back to ${marker ?? 'nothing'}, what was built by then is drawn, and listed`,
    seen.model.join() === wanted.join() && seen.listed.join() === wanted.join(),
    `drawn ${seen.model.join()} · listed ${seen.listed.join()} · wanted ${wanted.join()}`,
  );
  if (shots !== null && marker === 'a') await page.screenshot({ path: `${shots}/rollback-a.png` });
}

// ------------------------------------- a strict timeline, built into

// A body of its own made after everything else: rolled back to A, it had
// not happened yet, so it is outlined and not listed.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  window.wirecad.rollBack(null);
  graph.addNode('sketch.rectangle', { id: 'lateRect', inputs: { width: 10, height: 10, u: 80, v: 0 } });
  graph.addNode('solid.extrude', { id: 'late', label: 'Late', inputs: { distance: 5 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'lateRect', port: 'plane' });
  graph.connect({ node: 'lateRect', port: 'profile' }, { node: 'late', port: 'profile' });
  await window.__settle();
});
const late = await page.evaluate(async () => {
  window.wirecad.rollBack('a');
  await window.__settle();
  return { model: window.__model(), listed: window.__listed(), outlined: window.wirecad.outlined().sort() };
});
check(
  'a body made later on its own is outlined at A, and not listed',
  late.model.join() === 'a/solid,plate/solid' &&
    late.listed.join() === 'a/solid,plate/solid' &&
    late.outlined.includes('late/solid'),
  `drawn ${late.model.join()} · listed ${late.listed.join()} · outlined ${late.outlined.join()}`,
);

// Built while rolled back to A, a body goes in at that point in time: after
// A, before B. Rolled back to it, B, C and the union had not happened.
const built = await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.addNode('sketch.rectangle', { id: 'midRect', inputs: { width: 10, height: 10, u: 80, v: 30 } });
  graph.addNode('solid.extrude', { id: 'mid', label: 'Mid', inputs: { distance: 5 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'midRect', port: 'plane' });
  graph.connect({ node: 'midRect', port: 'profile' }, { node: 'mid', port: 'profile' });
  const order = graph.allNodes().map((n) => n.id);
  window.wirecad.rollBack('mid');
  await window.__settle();
  return {
    after: order.slice(order.indexOf('a') + 1, order.indexOf('a') + 3).join(),
    model: window.__model(),
    listed: window.__listed(),
  };
});
check('a body built while rolled back to A goes in right after it', built.after === 'midRect,mid', built.after);
check(
  'and rolled back to it, what came before is there and what came after is not',
  built.model.join() === 'a/solid,mid/solid,plate/solid' && built.listed.join() === built.model.join(),
  `drawn ${built.model.join()} · listed ${built.listed.join()}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/timeline-mid.png` });
await page.evaluate(() => window.wirecad.rollBack(null));

// ------------------------------- a sketch started while rolled back

await page.evaluate(async () => {
  window.wirecad.select(null);
  window.wirecad.rollBack('a');
  await window.__settle();
});
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.waitForTimeout(500);
const top = await page.evaluate(() => {
  const s = window.wirecad.viewport.screenPositionOf({ x: 10, y: 20, z: 20 });
  return { ...s, on: document.elementFromPoint(s.x, s.y)?.tagName ?? null, hit: window.wirecad.viewport.faceAt(s.x, s.y)?.body ?? null };
});
if (top.on !== 'CANVAS' || top.hit !== 'a/solid') throw new Error(`A's top is under ${top.on}, hitting ${top.hit}`);
await page.mouse.click(top.x, top.y);
await page.waitForTimeout(400);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(1500);
const drawing = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const at = window.wirecad.rolledBackTo();
  const order = graph.allNodes().map((n) => n.id);
  return {
    type: at === null ? null : graph.getNode(at)?.type,
    afterA: order.indexOf(at) > order.indexOf('a') && order.indexOf(at) < order.indexOf('b'),
    model: window.__model(),
  };
});
check(
  'a sketch started while rolled back to A is where the view now is, right after A',
  drawing.type === 'sketch.constrained' && drawing.afterA,
  `${drawing.type} · after A and before B: ${drawing.afterA}`,
);
check(
  'and what had happened by A is still on screen under it',
  drawing.model.join() === 'a/solid,plate/solid',
  drawing.model.join(),
);
if (shots !== null) await page.screenshot({ path: `${shots}/timeline-sketch.png` });
await page.getByRole('button', { name: 'Finish Sketch', exact: true }).click();
await page.waitForTimeout(800);
const finished = await page.evaluate(async () => {
  await window.__settle();
  return {
    at: window.wirecad.rolledBackTo(),
    sketches: window.wirecad.graph.allNodes().filter((n) => n.type === 'sketch.constrained').length,
  };
});
check(
  'finished empty, the sketch goes and the view is back at A',
  finished.at === 'a' && finished.sketches === 0,
  `rolled back to ${finished.at} · ${finished.sketches} sketches left`,
);
await page.evaluate(() => window.wirecad.rollBack(null));

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
