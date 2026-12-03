/**
 * Checks splitting a body by a plane: the dialog makes two bodies from one
 * node, each half is a body of its own to click, select and work on, a plane
 * that misses is refused rather than passed over, and the Structure panel
 * follows each half by the side it was born on.
 *
 *   npm run dev
 *   npm run verify:split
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
await page
  .locator('#kernel-status')
  .filter({ hasText: 'kernel ready' })
  .waitFor({ timeout: 180_000 });

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ` → ${detail}`}`);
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
  /** Every solid on screen as the model, by body: its volume and its centre. */
  window.__bodies = async () => {
    await window.__settle();
    const ghosts = window.wirecad.viewport.ghosts ?? new Map();
    const out = {};
    for (const mesh of window.wirecad.meshes()) {
      if (mesh.kind !== 'solid' || ghosts.has(mesh.body)) continue;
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
      let z = 0;
      for (let i = 2; i < p.length; i += 3) z += p[i];
      out[mesh.body] = { volume: Math.round(Math.abs(signed) / 6), z: z / (p.length / 3) };
    }
    return out;
  };
  /** The piece node standing for one side of the split, by that side. */
  window.__piece = (side) => {
    const { graph } = window.wirecad;
    const split = graph.allNodes().find((n) => n.type === 'solid.split');
    const wire = graph
      .outgoingEdges(split.id)
      .find((e) => e.from.port === side && graph.getNode(e.to.node)?.type === 'solid.piece');
    return wire?.to.node ?? null;
  };
  window.__error = (type) => {
    const node = window.wirecad.graph.allNodes().find((n) => n.type === type);
    return window.wirecad.reports().find((r) => r.nodeId === node?.id)?.error ?? null;
  };
});

// A 60 x 40 x 20 block, and a plane 8 above the XY plane to cut it with.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 20 } });
  graph.addNode('plane.offset', { id: 'cut', label: 'Lid line', inputs: { distance: 8 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'cut', port: 'plane' });
  window.wirecad.select('block');
  await window.__settle();
});

console.log('splitting through the dialog:');
const dialog = page.locator('.feature-dialog');
await page.getByRole('button', { name: 'Split Body', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
// The block was selected, so it is the body; the plane is chosen from the list.
const planeSelect = dialog.locator('.feature-row', { hasText: 'Plane' }).locator('select');
await planeSelect.selectOption({ label: 'Lid line' });
await page.waitForTimeout(300);

const preview = await page.evaluate(() => window.__bodies());
const previewVolumes = Object.values(preview).map((b) => b.volume).sort((a, b) => a - b);
check(
  'the preview is two bodies',
  previewVolumes.length === 2 && previewVolumes[0] === 19200 && previewVolumes[1] === 28800,
  previewVolumes.join(' + '),
);

await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);

const split = await page.evaluate(async () => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.split');
  const bodies = await window.__bodies();
  return { id: node?.id ?? null, front: window.__piece('front'), back: window.__piece('back'), bodies };
});
check(
  'each half is handed on by a piece node of its own',
  split.front !== null && split.back !== null,
  `${split.front} · ${split.back}`,
);
const front = split.bodies[`${split.front}/solid`];
const back = split.bodies[`${split.back}/solid`];
check(
  'the front is the side the plane faces',
  front !== undefined && front.volume === 28800 && front.z > 8,
  JSON.stringify(front),
);
check(
  'and the back the rest',
  back !== undefined && back.volume === 19200 && back.z < 8,
  JSON.stringify(back),
);

if (shots !== null) await page.screenshot({ path: `${shots}/split-made.png` });

console.log('each half is a body of its own:');
/**
 * Clicks a body where the camera can see it, and fails loudly if the click
 * would reach anything else.
 *
 * Not its centre: that is inside the block, and the ray through it from an
 * isometric camera meets the other half's side first. The middle of the +X
 * face, which the opening view looks at, is the body's own.
 */
async function clickBody(body) {
  const at = await page.evaluate((key) => {
    const mesh = window.wirecad.meshes().find((m) => m.body === key);
    const p = mesh.positions;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]);
      maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]);
      maxZ = Math.max(maxZ, p[i + 2]);
    }
    const point = { x: maxX, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
    const screen = window.wirecad.viewport.screenPositionOf(point);
    const element = document.elementFromPoint(screen.x, screen.y);
    const hit = window.wirecad.viewport.faceAt(screen.x, screen.y);
    return { ...screen, on: element?.tagName ?? null, hits: hit?.body ?? null };
  }, body);
  if (at.on !== 'CANVAS') throw new Error(`a click on ${body} would land on ${at.on}, not the view`);
  if (at.hits !== body) throw new Error(`a click meant for ${body} would hit ${at.hits}`);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(300);
}

await page.evaluate(() => window.wirecad.select(null));
await clickBody(`${split.back}/solid`);
const pickedBack = await page.evaluate(() => {
  const highlighted = window.wirecad.viewport.highlighted;
  return highlighted === null ? null : `${highlighted.node}/${highlighted.port ?? '*'}`;
});
check('clicking the back selects the back alone', pickedBack === `${split.back}/solid`, String(pickedBack));

// Move the back half down: the move must be wired from the back, not the
// first output of the node, and the front must not go with it.
await page.getByRole('button', { name: 'Move', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
const dz = dialog.locator('.feature-row', { hasText: 'Z' }).locator('input.feature-number');
await dz.fill('-5');
await dz.press('Enter');
await page.waitForTimeout(300);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);

const moved = await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const move = graph.allNodes().find((n) => n.type === 'solid.move');
  const wire = move === undefined ? undefined : graph.incomingEdge(move.id, 'solid');
  const bodies = await window.__bodies();
  return { from: wire === undefined ? null : `${wire.from.node}/${wire.from.port}`, move: move?.id, bodies };
});
check('a move is wired from the piece it was given', moved.from === `${split.back}/solid`, String(moved.from));
const movedBack = moved.bodies[`${moved.move}/result`];
const stayedFront = moved.bodies[`${split.front}/solid`];
check(
  'and moves only that half',
  movedBack !== undefined &&
    stayedFront !== undefined &&
    Math.abs(movedBack.z - (back.z - 5)) < 0.01 &&
    Math.abs(stayedFront.z - front.z) < 0.01,
  `back z ${movedBack?.z.toFixed(2)} (was ${back.z.toFixed(2)}) · front z ${stayedFront?.z.toFixed(2)}`,
);

console.log('the structure panel:');
const rows = await page.evaluate(() =>
  [...document.querySelectorAll('#structure .structure-row')].map((row) => ({
    name: row.querySelector('.structure-name')?.textContent ?? '',
    body: row.dataset.body,
  })),
);
check(
  'lists each half by where it was born',
  rows.map((r) => r.name).join(',') === 'Front,Back',
  rows.map((r) => r.name).join(','),
);
check(
  'and finds the back where it is now',
  rows.find((r) => r.name === 'Back')?.body === `${moved.move}/result`,
  String(rows.find((r) => r.name === 'Back')?.body),
);

await page.evaluate(() => window.wirecad.select(null));
await page.locator('#structure .structure-row', { hasText: 'Front' }).click();
await page.waitForTimeout(300);
const fromPanel = await page.evaluate(() => {
  const highlighted = window.wirecad.viewport.highlighted;
  return highlighted === null ? null : `${highlighted.node}/${highlighted.port ?? '*'}`;
});
check('clicking a row selects that body', fromPanel === `${split.front}/solid`, String(fromPanel));
const ghostsAfterRow = await page.evaluate(async () => {
  await window.__settle();
  return [...(window.wirecad.viewport.ghosts ?? new Map()).keys()];
});
// The front is on screen as the model already. Ghosting its node would also
// put up the back where it was before the move, a third slab nobody asked for.
check(
  'and puts up no ghost of the other half',
  ghostsAfterRow.length === 0,
  ghostsAfterRow.join(',') || 'no ghosts',
);

// The owner's report: hide a split whose half was moved, show it again, and
// the half from before the move came back. Each piece is hidden by itself
// now, and the split has nothing of its own to show.
console.log('hiding and showing a piece:');
await page.evaluate(() => window.wirecad.select(null));
const menuOf = async (row, entry) => {
  await page.locator('#structure .structure-row', { hasText: row }).click({ button: 'right' });
  const item = page.locator('.menu .menu-item', { hasText: entry }).first();
  await item.click();
  await page.evaluate(() => window.__settle());
};
await menuOf('Back', 'Hide');
let shown = await page.evaluate(() => window.__bodies());
check(
  'hiding the moved back leaves the front alone on screen',
  Object.keys(shown).join(',') === `${split.front}/solid`,
  Object.keys(shown).join(','),
);
await menuOf('Back', 'Show');
shown = await page.evaluate(() => window.__bodies());
check(
  'showing it again brings back the moved back, and not the one from before the move',
  Object.keys(shown).sort().join(',') === [`${split.front}/solid`, `${moved.move}/result`].sort().join(','),
  Object.keys(shown).join(','),
);
const splitEye = await page.evaluate(
  (id) => document.querySelector(`.node[data-node-id="${id}"] .node-eye`) !== null,
  split.id,
);
check('the split node has no eye: its pieces have one each', splitEye === false, String(splitEye));

if (shots !== null) {
  await page.screenshot({ path: `${shots}/split-structure.png` });
  await page.locator('#structure').screenshot({ path: `${shots}/split-panel.png` });
}

console.log('a plane that misses:');
await page.evaluate(async () => {
  window.wirecad.graph.setInput('cut', 'distance', 40);
  await window.__settle();
});
const missed = await page.evaluate(() => window.__error('solid.split'));
check('is refused, saying why', /does not cross/.test(missed ?? ''), String(missed));
await page.evaluate(async () => {
  window.wirecad.graph.setInput('cut', 'distance', 8);
  await window.__settle();
});

console.log('suppressing the split:');
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'solid.split');
  graph.setSuppressed(node.id, true);
  await window.__settle();
});
const suppressed = await page.evaluate(() => window.__bodies());
const whole = Object.values(suppressed).map((b) => b.volume);
check('hands the whole body on through the front', whole.join(',') === '48000', whole.join(','));
check(
  'and leaves the back\u2019s piece saying so',
  /nothing on this side/.test(
    (await page.evaluate(() => window.wirecad.reports().find((r) => r.nodeId === window.__piece('back'))?.error)) ?? '',
  ),
  String(await page.evaluate(() => window.wirecad.reports().find((r) => r.nodeId === window.__piece('back'))?.error)),
);

console.log('splitting by a surface:');
// The block again, and a wall swept up from a line along X at Y = 20, drawn 5
// below the block and 30 tall so it reaches past it above and below.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 20 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  graph.addNode('plane.offset', { id: 'below', inputs: { distance: -5 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'below', port: 'plane' });
  graph.addNode('sketch.constrained', {
    id: 'line',
    inputs: { points: [-10, 20, 70, 20], entities: [['line', 0, 1]], constraints: [], dims: [] },
  });
  graph.connect({ node: 'below', port: 'plane' }, { node: 'line', port: 'plane' });
  graph.addNode('solid.extrude', { id: 'wall', label: 'Wall', inputs: { distance: 30, operation: 'New surface' } });
  graph.connect({ node: 'line', port: 'profile' }, { node: 'wall', port: 'profile' });
  window.wirecad.select('block');
  await window.__settle();
});

await page.getByRole('button', { name: 'Split Body', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(500);
const waiting = await page.evaluate(() => window.__bodies());
check(
  'with nothing to cut with yet, the block stays as it was',
  JSON.stringify(waiting) === JSON.stringify({ 'block/solid': { volume: 48000, z: 10 } }),
  JSON.stringify(waiting),
);

await dialog.locator('.feature-row', { hasText: 'Surface' }).locator('select').selectOption({ label: 'Wall' });
await page.waitForTimeout(500);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);

const bySurface = await page.evaluate(async () => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.split');
  window.wirecad.select(null);
  await window.__settle();
  const kinds = Object.fromEntries(window.wirecad.meshes().map((m) => [m.body, m.kind]));
  const ys = (body) => {
    const mesh = window.wirecad.meshes().find((m) => m.body === body);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 1; i < (mesh?.positions.length ?? 0); i += 3) {
      lo = Math.min(lo, mesh.positions[i]);
      hi = Math.max(hi, mesh.positions[i]);
    }
    return [lo, hi];
  };
  return {
    id: node?.id ?? null,
    from: node === undefined ? null : window.wirecad.graph.incomingEdge(node.id, 'surface')?.from.node ?? null,
    bodies: await window.__bodies(),
    kinds,
    frontKey: `${window.__piece('front')}/solid`,
    backKey: `${window.__piece('back')}/solid`,
    front: ys(`${window.__piece('front')}/solid`),
    back: ys(`${window.__piece('back')}/solid`),
  };
});
check('the split is wired to the wall as its surface', bySurface.from === 'wall', String(bySurface.from));
check(
  'it cuts the block in two along the wall, the front on the side it faces',
  bySurface.bodies[bySurface.frontKey]?.volume === 24000 &&
    bySurface.bodies[bySurface.backKey]?.volume === 24000 &&
    Math.abs(bySurface.front[0] - 20) < 1e-3 &&
    Math.abs(bySurface.back[1] - 20) < 1e-3,
  `front Y ${bySurface.front.map((v) => v.toFixed(2)).join('–')} · back Y ${bySurface.back.map((v) => v.toFixed(2)).join('–')}`,
);
check(
  'and the wall it was cut with stays on screen',
  bySurface.kinds['wall/solid'] === 'sheet',
  JSON.stringify(bySurface.kinds),
);
if (shots !== null) await page.screenshot({ path: `${shots}/split-surface.png` });

console.log('naming the pieces:');
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 20 } });
  graph.addNode('plane.offset', { id: 'cut', label: 'Lid line', inputs: { distance: 8 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'cut', port: 'plane' });
  window.wirecad.select('block');
  await window.__settle();
});
await page.getByRole('button', { name: 'Split Body', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await dialog.locator('.feature-row', { hasText: 'Plane' }).locator('select').selectOption({ label: 'Lid line' });
await dialog.locator('.feature-row', { hasText: 'Front name' }).locator('input.feature-text').fill('Lid');
await dialog.locator('.feature-row', { hasText: 'Back name' }).locator('input.feature-text').fill('Base');
await page.waitForTimeout(400);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
const rowNames = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('#structure .structure-row .structure-name')].map((el) => el.textContent),
  );
let listed = await rowNames();
check('the halves are called what the dialog named them', listed.join(',') === 'Lid,Base', listed.join(','));

// Renamed in place, by double-clicking the row.
await page.locator('#structure .structure-row', { hasText: 'Base' }).dblclick();
const renameField = page.locator('#structure input.structure-rename');
await renameField.fill('Tray');
await renameField.press('Enter');
await page.waitForTimeout(400);
listed = await rowNames();
const stored = await page.evaluate(() => window.wirecad.graph.getNode(window.__piece('back'))?.label ?? null);
check(
  'and a half is renamed by double-clicking its row, on its piece',
  listed.join(',') === 'Lid,Tray' && stored === 'Tray',
  `${listed.join(',')} · stored ${stored}`,
);
if (shots !== null) await page.locator('#structure').screenshot({ path: `${shots}/split-names.png` });

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
