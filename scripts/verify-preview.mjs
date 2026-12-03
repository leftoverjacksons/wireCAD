/**
 * Checks that a feature dialog shows what it is about to make, before it makes
 * it: the preview is in the model while the dialog is open, follows its
 * numbers, follows the handle dragged in the view, survives Create, and leaves
 * nothing behind on Cancel.
 *
 *   npm run dev
 *   npm run verify:preview
 */
import { chromium } from 'playwright';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page
  .locator('#kernel-status')
  .filter({ hasText: 'kernel ready' })
  .waitFor({ timeout: 180_000 });

await page.evaluate(() => {
  window.__volume = (mesh) => {
    const p = mesh.positions;
    const ix = mesh.indices;
    let total = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i] * 3;
      const b = ix[i + 1] * 3;
      const c = ix[i + 2] * 3;
      total +=
        p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return Math.abs(total) / 6;
  };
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
  // What the model currently holds for the feature being previewed.
  window.__body = async (type) => {
    await window.__settle();
    const { graph } = window.wirecad;
    const node = graph.allNodes().find((candidate) => candidate.type === type);
    if (node === undefined) return { present: false };
    const mesh = window.wirecad.meshes().find((m) => m.nodeId === node.id);
    return {
      present: true,
      id: node.id,
      error: window.wirecad.reports().find((r) => r.nodeId === node.id)?.error ?? null,
      volume: mesh === undefined ? null : window.__volume(mesh),
      shown: window.wirecad.visible().includes(node.id),
    };
  };
});

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

// A profile on its own, with nothing built from it yet.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.rectangle', {
    id: 'plate',
    label: 'Plate',
    inputs: { width: 60, height: 40 },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'plate', port: 'plane' });
  await window.__settle();
  window.wirecad.select('plate');
});

const undoBefore = await page.evaluate(() => window.wirecad.history.canUndo);

await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible', timeout: 10_000 });

// Nothing has been pressed but Extrude: the body should already be there.
const previewed = await page.evaluate(() => window.__body('solid.extrude'));
check('a body before Create    ', previewed.present && Math.abs(previewed.volume - 24000) < 1,
  previewed.error ?? `${previewed.volume?.toFixed(0)} mm3`);

// Typing a distance moves it, still without pressing Create.
await page.locator('.feature-dialog input[type=number]').first().fill('25');
const retyped = await page.evaluate(() => window.__body('solid.extrude'));
check('it follows the number   ', retyped.present && Math.abs(retyped.volume - 60000) < 1,
  retyped.error ?? `${retyped.volume?.toFixed(0)} mm3`);

// The arrow on the model sets the same number.
const handle = await page.evaluate(() => window.wirecad.handleAt());
check('an arrow to drag        ', handle !== null, handle === null ? 'no handle' : `at ${Math.round(handle.x)}, ${Math.round(handle.y)}`);

let dragged = { present: false };
let draggedDistance = null;
if (handle !== null) {
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x, handle.y - 60, { steps: 12 });
  await page.mouse.up();
  draggedDistance = await page.evaluate(() =>
    Number(document.querySelector('.feature-dialog input[type=number]').value),
  );
  dragged = await page.evaluate(() => window.__body('solid.extrude'));
}
check('dragging sets the number', draggedDistance !== null && draggedDistance > 25,
  `${draggedDistance} mm`);
check('and the body follows it ', dragged.present && draggedDistance !== null &&
  Math.abs(dragged.volume - 60 * 40 * draggedDistance) / (60 * 40 * draggedDistance) < 0.001,
  dragged.error ?? `${dragged.volume?.toFixed(0)} mm3`);

// Cancel takes it back out, and leaves no undo step behind.
await page.locator('.feature-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
const cancelled = await page.evaluate(async () => {
  await window.__settle();
  return {
    body: await window.__body('solid.extrude'),
    canUndo: window.wirecad.history.canUndo,
    nodes: window.wirecad.graph.allNodes().length,
  };
});
check('Cancel takes it back out', !cancelled.body.present, cancelled.body.present ? 'still there' : 'gone');
check('and leaves no undo step ', cancelled.canUndo === undoBefore && cancelled.nodes === 2,
  `canUndo ${cancelled.canUndo}, ${cancelled.nodes} nodes`);

// Create keeps exactly what was on screen, and one undo removes it.
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible' });
await page.locator('.feature-dialog input[type=number]').first().fill('12');
const beforeCreate = await page.evaluate(() => window.__body('solid.extrude'));
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
const afterCreate = await page.evaluate(() => window.__body('solid.extrude'));
check('Create keeps that body  ',
  beforeCreate.present && afterCreate.present &&
  Math.abs(afterCreate.volume - beforeCreate.volume) < 1e-6 &&
  Math.abs(afterCreate.volume - 28800) < 1,
  `${beforeCreate.volume?.toFixed(0)} → ${afterCreate.volume?.toFixed(0)} mm3`);

const undone = await page.evaluate(async () => {
  window.wirecad.history.undo();
  return window.__body('solid.extrude');
});
check('one undo removes it     ', !undone.present, undone.present ? 'still there' : 'gone');

// A fillet previews as the edges are picked.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  await window.__settle();
});
const plain = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const bore = graph.allNodes().find((n) => n.label === 'Bore');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === bore?.id);
  return { volume: mesh === undefined ? null : window.__volume(mesh) };
});

await page.getByRole('button', { name: 'Fillet', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible' });

// Click vertical edges of the block, chosen from the mesh the worker sent. The
// preview replaces the body they are on, so picking more than one is only
// possible if that body stays in the view.
const verticals = await page.evaluate(() => {
  const bore = window.wirecad.graph.allNodes().find((n) => n.label === 'Bore');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === bore?.id);
  if (mesh === undefined) return [];
  return mesh.edges
    .map((edge, index) => ({ index, edge }))
    .filter(({ edge }) => Math.abs(edge.direction.z) > 0.9 && edge.length > 15)
    .slice(0, 3)
    .map(({ edge }) => window.wirecad.viewport.screenPositionOf(edge.midpoint));
});

const picked = [];
for (const at of verticals) {
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(500);
  picked.push(await page.evaluate(() => document.querySelector('.feature-chip')?.textContent ?? ''));
}

const filleted = await page.evaluate(() => window.__body('solid.fillet'));
check('a fillet as edges are picked',
  filleted.present && filleted.error === null && filleted.volume !== null &&
  filleted.volume < plain.volume,
  filleted.error ?? `${filleted.volume?.toFixed(0)} mm3 against ${plain.volume?.toFixed(0)}`);
check('every edge picked, not one',
  picked[picked.length - 1] === `${verticals.length} edges of Bore`,
  picked.join(' → '));

// The radius has an arrow too, on the edge it rounds.
const radiusHandle = await page.evaluate(() => window.wirecad.handleAt());
check('a radius arrow to drag  ', radiusHandle !== null,
  radiusHandle === null ? 'no handle' : `at ${Math.round(radiusHandle.x)}, ${Math.round(radiusHandle.y)}`);

let pulled = { present: false };
let pulledRadius = null;
if (radiusHandle !== null) {
  await page.mouse.move(radiusHandle.x, radiusHandle.y);
  await page.mouse.down();
  await page.mouse.move(radiusHandle.x - 25, radiusHandle.y - 25, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  pulledRadius = await page.evaluate(() =>
    Number(document.querySelector('.feature-dialog input[type=number]').value),
  );
  pulled = await page.evaluate(() => window.__body('solid.fillet'));
}
// A drag never moves the number faster than a square-on one would, so a pull of
// this size stays in the range a fillet can actually be built at.
check('dragging sets the radius', pulledRadius !== null && pulledRadius > 2 && pulledRadius < 20,
  `${pulledRadius} mm`);
check('and the body follows it ', pulled.present && pulled.error === null &&
  pulled.volume !== null && filleted.volume !== null && pulled.volume < filleted.volume,
  pulled.error ?? `${pulled.volume?.toFixed(0)} mm3 against ${filleted.volume?.toFixed(0)}`);

await page.locator('.feature-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
const afterFillet = await page.evaluate(async () => {
  await window.__settle();
  return window.__body('solid.fillet');
});
check('and Cancel undoes it    ', !afterFillet.present, afterFillet.present ? 'still there' : 'gone');

console.log('shell with more than one open face:');
// A plain 60 x 40 x 20 block. Shell, then the top, then a side: both open,
// the second picked off the block while the preview of the first stands over it.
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
await page.getByRole('button', { name: 'Shell', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible', timeout: 10_000 });

/** Clicks a model point, after the view says a click there lands on the block. */
const clickFace = async (point, what) => {
  const at = await page.evaluate((p) => {
    const s = window.wirecad.viewport.screenPositionOf(p);
    return {
      ...s,
      on: document.elementFromPoint(s.x, s.y)?.tagName ?? null,
      hit: window.wirecad.viewport.faceAt(s.x, s.y)?.body ?? null,
    };
  }, point);
  if (at.on !== 'CANVAS' || at.hit !== 'block/solid') {
    throw new Error(`${what} is under ${at.on}, hitting ${at.hit}`);
  }
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
  await page.evaluate(() => window.__settle());
};
await clickFace({ x: 30, y: 20, z: 20 }, 'the top');
// Whichever side faces this camera: +X, or -Y.
const side = await page.evaluate(() => {
  for (const [name, p] of [['+X', { x: 60, y: 20, z: 10 }], ['-Y', { x: 30, y: 0, z: 10 }]]) {
    const s = window.wirecad.viewport.screenPositionOf(p);
    const hit = window.wirecad.viewport.faceAt(s.x, s.y);
    if (hit?.body === 'block/solid' && document.elementFromPoint(s.x, s.y)?.tagName === 'CANVAS') {
      return { name, point: p };
    }
  }
  return null;
});
if (side === null) throw new Error('neither side of the block is there to click');
await clickFace(side.point, `the ${side.name} side`);
const chip = await page.locator('.feature-dialog .feature-chip').first().textContent();
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
const shelled = await page.evaluate(async () => {
  window.wirecad.select(null);
  return { ...(await window.__body('solid.shell')), faces: (() => {
    const node = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.shell');
    return node === undefined ? null : window.wirecad.graph.inputValue(node.id, 'faces');
  })() };
});
// Two off the walls that stay, nothing off the two opened.
const expected = side.name === '+X' ? 48000 - 58 * 36 * 18 : 48000 - 56 * 38 * 18;
check(
  'two faces picked open both  ',
  shelled.error === null && Array.isArray(shelled.faces) && shelled.faces.length === 4 &&
    Math.abs(shelled.volume - expected) < 1,
  `${chip} · ${shelled.volume?.toFixed(0)} mm3, wanted ${expected} · ${shelled.error ?? 'no error'}`,
);
if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/shell-two-faces.png` });

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
