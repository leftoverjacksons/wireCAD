/**
 * Checks surfaces as bodies: a sketch that does not close extrudes, by
 * default, into a sheet; a sheet is drawn from both sides in two colours, so
 * which way it faces can be read; it is picked and listed like any body, as a
 * surface; and an STL, which is for printing, refuses it.
 *
 *   npm run dev
 *   npm run verify:surface
 */
import { chromium } from 'playwright';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.SHOTS_DIR ?? null;

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page
  .locator('#kernel-status')
  .filter({ hasText: 'kernel ready' })
  .waitFor({ timeout: 180_000 });

/** Opens a toolbar tab: each tab shows only its own buttons. */
const openTab = (name) => page.locator('.toolbar-tabs').getByRole('button', { name, exact: true }).click();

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
});

/** The colour on screen at a point, read from a screenshot rather than the canvas. */
async function pixel(x, y) {
  const png = (await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, png);
}

// An L that stops short — 40 along X, then 20 along Y — drawn on XY.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.constrained', {
    id: 'curve',
    label: 'Curve',
    inputs: {
      points: [0, 0, 40, 0, 40, 20],
      entities: [
        ['line', 0, 1],
        ['line', 1, 2],
      ],
      constraints: [],
      dims: [],
    },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'curve', port: 'plane' });
  window.wirecad.select('curve');
  await window.__settle();
});

console.log('extruding a curve:');
const sketchError = await page.evaluate(
  () => window.wirecad.reports().find((r) => r.nodeId === 'curve')?.error ?? null,
);
check('a sketch that does not close is not an error', sketchError === null, String(sketchError));

const dialog = page.locator('.feature-dialog');
await openTab('Solid');
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
const distance = dialog.locator('.feature-row', { hasText: 'Distance' }).locator('input.feature-number');
await distance.fill('15');
await distance.press('Enter');
await page.waitForTimeout(1500);

const chosen = await page.evaluate(() => {
  const row = [...document.querySelectorAll('.feature-dialog .feature-row')].find((r) =>
    r.textContent.includes('Operation'),
  );
  return {
    operation: row?.querySelector('select')?.value ?? null,
    label: row?.querySelector('.feature-label')?.textContent ?? '',
    reason: document.querySelector('.feature-dialog')?.textContent ?? '',
  };
});
check(
  'defaults to a new surface, and says why',
  chosen.operation === 'New surface' && chosen.label.includes('auto') && chosen.reason.includes('closes no outline'),
  `${chosen.operation} · ${chosen.label}`,
);

await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);

const made = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const extrude = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.extrude');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === extrude?.id);
  return { id: extrude?.id ?? null, kind: mesh?.kind ?? null, body: mesh?.body ?? null, faces: mesh?.faces.length ?? 0 };
});
check('what it makes is a sheet', made.kind === 'sheet' && made.faces === 2, `${made.kind} · ${made.faces} faces`);

console.log('drawn from both sides:');
// From this camera both walls of the L show the same side of the sheet: the
// walls turn with the L, and so does the way the camera sees them. Drawing the
// curve the other way round turns the sheet over, so the same wall must change
// from one colour to the other.
const walls = await page.evaluate(() => {
  const { viewport } = window.wirecad;
  const along = viewport.screenPositionOf({ x: 20, y: 0, z: 7.5 });
  const up = viewport.screenPositionOf({ x: 40, y: 10, z: 7.5 });
  const on = (p) => document.elementFromPoint(p.x, p.y)?.tagName ?? null;
  return { along, up, onAlong: on(along), onUp: on(up), hitAlong: viewport.faceAt(along.x, along.y), hitUp: viewport.faceAt(up.x, up.y) };
});
if (walls.onAlong !== 'CANVAS' || walls.onUp !== 'CANVAS') {
  throw new Error(`a wall is under ${walls.onAlong} / ${walls.onUp}, not the view`);
}
check(
  'both walls are there to pick',
  walls.hitAlong?.body === made.body && walls.hitUp?.body === made.body,
  `${walls.hitAlong?.body} / ${walls.hitUp?.body}`,
);
// The front is orange and the back a cool grey-blue: red outweighs blue on
// the one and not on the other.
const warm = (c) => c[0] - c[2];
const asDrawn = await pixel(walls.along.x, walls.along.y);

if (shots !== null) await page.screenshot({ path: `${shots}/surface.png` });

await page.evaluate(async () => {
  window.wirecad.graph.setInput('curve', 'entities', [
    ['line', 2, 1],
    ['line', 1, 0],
  ]);
  await window.__settle();
});
const turned = await pixel(walls.along.x, walls.along.y);
check(
  'drawing the curve the other way round turns the sheet over',
  Math.sign(warm(asDrawn)) !== Math.sign(warm(turned)) && Math.abs(warm(asDrawn) - warm(turned)) > 60,
  `${asDrawn.join(',')} then ${turned.join(',')}`,
);

if (shots !== null) await page.screenshot({ path: `${shots}/surface-turned.png` });


console.log('a body like any other:');
await page.mouse.click(walls.up.x, walls.up.y);
await page.waitForTimeout(400);
const picked = await page.evaluate(() => window.wirecad.viewport.highlighted?.node ?? null);
check('clicking it selects it', picked === made.id, String(picked));

const row = await page.evaluate(() =>
  [...document.querySelectorAll('#structure .structure-row')].map((r) => ({
    name: r.querySelector('.structure-name')?.textContent ?? '',
    kind: r.querySelector('.structure-kind')?.textContent ?? '',
  })),
);
check(
  'the Structure panel lists it as a surface',
  row.length === 1 && row[0].kind === 'Surface',
  JSON.stringify(row),
);

if (shots !== null) await page.locator('#structure').screenshot({ path: `${shots}/surface-panel.png` });

console.log('exporting it:');
// Export is offered on what is right-clicked: the surface's row in the
// Structure panel here.
await page.evaluate(() => window.wirecad.select(null));
const surfaceRow = page.locator('#structure .structure-row').first();
await surfaceRow.click({ button: 'right' });
await page.locator('.menu-item[data-action="export-stl"]').click();
await page.waitForTimeout(1500);
const status = await page.locator('#kernel-status').textContent();
check('an STL refuses a surface, saying why', /cannot be printed/.test(status ?? ''), status);

await surfaceRow.click({ button: 'right' });
const stepDownload = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
await page.locator('.menu-item[data-action="export-step"]').click();
const stepFile = await stepDownload;
check(
  'a STEP of it is written, from the row in the panel',
  stepFile !== null && stepFile.suggestedFilename().endsWith('.step'),
  stepFile === null ? 'no download' : stepFile.suggestedFilename(),
);
check(
  'and the toolbar no longer has export buttons',
  (await page.locator('.toolbar').getByRole('button', { name: 'STL', exact: true }).count()) === 0,
);

console.log('a surface from a face:');
// A 60 × 40 × 20 block, and its top copied off by right-clicking it.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 20 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  window.wirecad.select(null);
  await window.__settle();
});
const top = await page.evaluate(() => {
  const at = window.wirecad.viewport.screenPositionOf({ x: 30, y: 20, z: 20 });
  return { ...at, on: document.elementFromPoint(at.x, at.y)?.tagName ?? null, hit: window.wirecad.viewport.faceAt(at.x, at.y) };
});
if (top.on !== 'CANVAS' || top.hit?.body !== 'block/solid') {
  throw new Error(`the block's top is under ${top.on}, hitting ${top.hit?.body}`);
}
await page.mouse.move(top.x, top.y);
await page.mouse.click(top.x, top.y, { button: 'right' });
await page.waitForTimeout(400);
await page.locator('[data-action="copy-face"]').click();
await page.waitForTimeout(300);

const copied = await page.evaluate(async () => {
  await window.__settle();
  const copy = window.wirecad.graph.allNodes().find((n) => n.type === 'surface.copyface');
  const kinds = Object.fromEntries(window.wirecad.meshes().map((m) => [m.body, m.kind]));
  return { id: copy?.id ?? null, kinds, error: window.wirecad.reports().find((r) => r.nodeId === copy?.id)?.error ?? null };
});
check(
  'copying the top makes a surface and leaves the block',
  copied.kinds[`${copied.id}/surface`] === 'sheet' && copied.kinds['block/solid'] === 'solid',
  JSON.stringify(copied.kinds) + (copied.error === null ? '' : ` · ${copied.error}`),
);

// Offset the copy 10 up, through the toolbar, with the copy selected.
await openTab('Surface');
await page.getByRole('button', { name: 'Offset Surface', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
const offsetBy = dialog.locator('.feature-row', { hasText: 'Distance' }).locator('input.feature-number');
await offsetBy.fill('10');
await offsetBy.press('Enter');
await page.waitForTimeout(500);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);

const offset = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'surface.offset');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === node?.id);
  let z = 0;
  for (let i = 2; i < (mesh?.positions.length ?? 0); i += 3) z += mesh.positions[i];
  return {
    kind: mesh?.kind ?? null,
    z: mesh === undefined ? null : z / (mesh.positions.length / 3),
    from: node === undefined ? null : window.wirecad.graph.incomingEdge(node.id, 'surface')?.from.node ?? null,
    shown: window.wirecad.bodies().length,
  };
});
check(
  'the offset copy stands 10 above the top, and all three are on screen',
  offset.kind === 'sheet' && Math.abs(offset.z - 30) < 1e-3 && offset.from === copied.id && offset.shown === 3,
  JSON.stringify(offset),
);
const listed = await page.evaluate(() =>
  [...document.querySelectorAll('#structure .structure-row')].map(
    (r) => `${r.querySelector('.structure-name')?.textContent}:${r.querySelector('.structure-kind')?.textContent}`,
  ),
);
check(
  'the Structure panel lists the block and both surfaces',
  listed.join(',') === 'Block:Body,Copy Face:Surface,Offset Surface:Surface',
  listed.join(','),
);

if (shots !== null) {
  await page.screenshot({ path: `${shots}/surface-offset.png` });
  await openTab('Surface');
  const button = await page.getByRole('button', { name: 'Offset Surface', exact: true }).boundingBox();
  await page.screenshot({
    path: `${shots}/surface-toolbar.png`,
    clip: { x: button.x - 160, y: button.y - 4, width: button.width + 170, height: button.height + 8 },
  });
}

console.log('offsetting a face of a solid:');
// The block alone, selected, as someone would start: Offset Surface should not
// take the solid, but wait for a face of it to be clicked, and copy that off.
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
await page.getByRole('button', { name: 'Offset Surface', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
const waitingForFace = await dialog
  .locator('.feature-row', { hasText: 'Surface or face' })
  .locator('select')
  .inputValue();
check('a selected solid is not taken as the surface', waitingForFace === '', JSON.stringify(waitingForFace));

const blockTop = await page.evaluate(() => {
  const at = window.wirecad.viewport.screenPositionOf({ x: 30, y: 20, z: 20 });
  return { ...at, on: document.elementFromPoint(at.x, at.y)?.tagName ?? null, hit: window.wirecad.viewport.faceAt(at.x, at.y)?.body ?? null };
});
if (blockTop.on !== 'CANVAS' || blockTop.hit !== 'block/solid') {
  throw new Error(`the block's top is under ${blockTop.on}, hitting ${blockTop.hit}`);
}
await page.mouse.click(blockTop.x, blockTop.y);
await page.waitForTimeout(500);
const faceDistance = dialog.locator('.feature-row', { hasText: 'Distance' }).locator('input.feature-number');
await faceDistance.fill('10');
await faceDistance.press('Enter');
await page.waitForTimeout(500);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
const offsetFace = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const { graph } = window.wirecad;
  const offset = graph.allNodes().find((n) => n.type === 'surface.offset');
  const feed = offset === undefined ? undefined : graph.incomingEdge(offset.id, 'surface');
  const copy = feed === undefined ? undefined : graph.getNode(feed.from.node);
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === offset?.id);
  let z = 0;
  for (let i = 2; i < (mesh?.positions.length ?? 0); i += 3) z += mesh.positions[i];
  return {
    chain: `${copy?.type ?? '?'} → ${offset?.type ?? '?'}`,
    copiedFrom: copy === undefined ? null : graph.incomingEdge(copy.id, 'solid')?.from.node ?? null,
    z: mesh === undefined ? null : z / (mesh.positions.length / 3),
    errors: window.wirecad.reports().filter((r) => r.error !== undefined).map((r) => r.error),
  };
});
check(
  'clicking its top copies the face off and offsets the copy',
  offsetFace.chain === 'surface.copyface → surface.offset' &&
    offsetFace.copiedFrom === 'block' &&
    Math.abs((offsetFace.z ?? 0) - 30) < 1e-3 &&
    offsetFace.errors.length === 0,
  JSON.stringify(offsetFace),
);

console.log('the graph says what the dialog chose:');
// An extrude whose operation the dialog decided must show that decision on
// its node, not the value the node was first made with.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.constrained', {
    id: 'curve',
    inputs: { points: [0, 0, 40, 0, 40, 20], entities: [['line', 0, 1], ['line', 1, 2]], constraints: [], dims: [] },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'curve', port: 'plane' });
  window.wirecad.select('curve');
  await window.__settle();
});
await openTab('Solid');
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(1500);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(800);
const onNode = await page.evaluate(() => {
  const extrude = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.extrude');
  const element = document.querySelector(`[data-node-id="${extrude?.id}"]`);
  return {
    stored: extrude === undefined ? null : window.wirecad.graph.inputValue(extrude.id, 'operation'),
    shown: element?.querySelector('select.port-choice')?.value ?? null,
  };
});
check(
  "the extrude node's Operation reads what was chosen",
  onNode.stored === 'New surface' && onNode.shown === 'New surface',
  JSON.stringify(onNode),
);

console.log('the Surface tab:');
// A closed rectangle, extruded from the Surface tab: a tube, without choosing
// anything, where the Solid tab's Extrude would make a block of it.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.constrained', {
    id: 'outline',
    inputs: {
      points: [0, 0, 50, 0, 50, 30, 0, 30],
      entities: [['line', 0, 1], ['line', 1, 2], ['line', 2, 3], ['line', 3, 0]],
      constraints: [],
      dims: [],
    },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'outline', port: 'plane' });
  window.wirecad.select('outline');
  await window.__settle();
});
await openTab('Surface');
await page.getByRole('button', { name: 'Extrude Surface', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(600);
const tube = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  return window.wirecad.meshes().map((m) => `${m.kind}:${m.faces.length}`);
});
check(
  'a closed outline extruded from the Surface tab is a tube',
  tube.length === 1 && tube[0] === 'sheet:4',
  tube.join(','),
);
if (shots !== null) {
  const tabRow = await page.locator('.toolbar').boundingBox();
  await page.screenshot({ path: `${shots}/surface-tab.png`, clip: { x: tabRow.x, y: tabRow.y, width: tabRow.width, height: tabRow.height } });
}
await openTab('Solid');

console.log('exporting from the graph and the whole design:');
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  window.wirecad.select(null);
  await window.__settle();
});
// A node's own menu, in the graph: everything it makes.
const boreNode = await page.evaluate(() => window.wirecad.graph.allNodes().find((n) => n.label === 'Bore')?.id);
await page.locator(`[data-node-id="${boreNode}"] .node-title`).click({ button: 'right' });
const stlDownload = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
await page.locator('.menu-item[data-action="export-stl"]').click();
const stlFile = await stlDownload;
check(
  "an STL is written from the node's menu in the graph",
  stlFile !== null && stlFile.suggestedFilename().endsWith('.stl'),
  stlFile === null ? 'no download' : stlFile.suggestedFilename(),
);
// The panel around its rows: the whole design.
const card = await page.locator('#structure').evaluate((element) => {
  const box = element.closest('.side-card').getBoundingClientRect();
  return { x: box.left + box.width - 12, y: box.top + 10 };
});
await page.mouse.click(card.x, card.y, { button: 'right' });
const allTitle = await page.locator('.menu .menu-title').textContent();
const allDownload = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
await page.locator('.menu-item[data-action="export-step"]').click();
const allFile = await allDownload;
check(
  'a right-click on the panel itself exports the whole design',
  allTitle === 'The design' && allFile !== null && allFile.suggestedFilename().endsWith('.step'),
  `${allTitle} · ${allFile === null ? 'no download' : allFile.suggestedFilename()}`,
);

console.log('the right-click menu:');
// Windows fires the browser's own menu after the button comes back up, by
// which time ours is under the cursor and takes the event.
const sheetPoint = await page.evaluate(() => {
  const at = window.wirecad.viewport.screenPositionOf({ x: 20, y: 0, z: 5 });
  return { ...at, hit: window.wirecad.viewport.faceAt(at.x, at.y)?.body ?? null };
});
if (sheetPoint.hit === null) throw new Error('no body under the right-click point');
await page.mouse.move(sheetPoint.x, sheetPoint.y);
await page.mouse.click(sheetPoint.x, sheetPoint.y, { button: 'right' });
await page.waitForTimeout(400);
const prevented = await page.evaluate(() => {
  const menu = document.querySelector('.menu');
  if (menu === null) return null;
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  menu.dispatchEvent(event);
  return event.defaultPrevented;
});
check("a right-click landing on our menu does not open the browser's", prevented === true, String(prevented));

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
