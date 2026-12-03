/**
 * Checks picking in the view rather than from lists: every plane the design
 * makes is drawn and can be clicked wherever a plane is asked for (Offset
 * Plane, Create Sketch, Split Body); a sketch's lines and regions can be
 * clicked wherever a profile is asked for, an extruded one included; and a
 * Structure panel row hides and shows its body from its own menu.
 *
 *   npm run dev
 *   npm run verify:picking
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
      if (window.wirecad.solves() === seen && !window.wirecad.pending()) return;
    }
    throw new Error(`solve did not settle (pending=${window.wirecad.pending()})`);
  };
});
const settle = () => page.evaluate(() => window.__settle());

const openTab = (name) => page.locator('.toolbar-tabs').getByRole('button', { name, exact: true }).click();
const dialog = page.locator('.feature-dialog');
const cancel = async () => {
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.waitForTimeout(400);
};

/** Clicks a point, failing loudly if something other than the view is there. */
async function clickView(point, what) {
  if (point === null) throw new Error(`nowhere to click ${what}`);
  const under = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y) === window.wirecad.viewport.canvas,
    point,
  );
  if (!under) throw new Error(`${what}: the click at ${point.x},${point.y} would not reach the view`);
  await page.mouse.move(point.x, point.y);
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(500);
}

/** Somewhere the view says is on the drawn square for this plane node. */
const onPlane = (nodeId) => page.evaluate((id) => window.wirecad.viewport.designPlaneScreenPoint(id), nodeId);

// --------------------------------------------------------------- the planes
// The starter block, 60 × 40 × 20, and an offset plane 10 above the XY plane:
// through the middle of the block, as a plane made to cut it usually is.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('plane.offset', { id: 'mid', label: 'Middle', inputs: { distance: 10 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'mid', port: 'plane' });
  window.wirecad.select(null);
});
await settle();

console.log('every plane drawn:');
check(
  'an offset plane is on screen with nothing selected',
  (await page.evaluate(() => window.wirecad.viewport.designPlanesShown())).includes('mid'),
  JSON.stringify(await page.evaluate(() => window.wirecad.viewport.designPlanesShown())),
);
if (shots !== null) await page.screenshot({ path: `${shots}/picking-planes.png` });

const square = await onPlane('mid');
await clickView(square, 'the offset plane');
check(
  'clicking it selects the plane node',
  (await page.evaluate(() => document.querySelector('.node-selected .node-title')?.textContent ?? '')) === 'Middle',
  await page.evaluate(() => document.querySelector('.node-selected .node-title')?.textContent ?? 'nothing'),
);
check(
  'and it is lit where it is drawn, not drawn twice',
  (await page.evaluate(() => window.wirecad.viewport.selectedPlaneShown())) === 'drawn',
  String(await page.evaluate(() => window.wirecad.viewport.selectedPlaneShown())),
);
await page.evaluate(() => window.wirecad.select(null));

// Low on the block's front face: the plane, laid across the block above it,
// is in front of that point from this camera. Nothing is asking for a plane,
// so the block is what is clicked.
const underPlane = await page.evaluate(() => window.wirecad.viewport.screenPositionOf({ x: 30, y: 0, z: 3 }));
const coveredBy = await page.evaluate(({ x, y }) => window.wirecad.viewport.datumAt(x, y), underPlane);
await clickView(underPlane, 'the block under the plane');
const tookBody = await page.evaluate(() => document.querySelector('.node-selected .node-title')?.textContent ?? 'nothing');
check(
  'a body under a drawn plane is still clicked as the body',
  tookBody !== 'Middle' && coveredBy === null,
  `${tookBody}; plane hit there: ${coveredBy}`,
);
await page.evaluate(() => window.wirecad.select(null));

console.log('');
console.log('clicked where a plane is asked for:');

await openTab('Solid');
await page.getByRole('button', { name: 'Offset Plane', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 5_000 });
await clickView(await onPlane('mid'), 'the plane, for Offset Plane');
check(
  'Offset Plane takes it',
  (await page.evaluate(() => window.wirecad.dialog.operandNode('plane'))) === 'mid',
  String(await page.evaluate(() => window.wirecad.dialog.operandNode('plane'))),
);
await cancel();

await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 5_000 });
await clickView(await onPlane('mid'), 'the plane, for Create Sketch');
check(
  'Create Sketch takes it',
  (await page.evaluate(() => window.wirecad.dialog.operandNode('plane'))) === 'mid',
  String(await page.evaluate(() => window.wirecad.dialog.operandNode('plane'))),
);
await cancel();

await page.getByRole('button', { name: 'Split Body', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 5_000 });
// The body first, by its front face, low down where the plane does not reach.
const bodyPoint = await page.evaluate(() => window.wirecad.viewport.screenPositionOf({ x: 30, y: 0, z: 3 }));
await clickView(bodyPoint, 'the block');
await clickView(await onPlane('mid'), 'the plane, for Split Body');
check(
  'Split Body takes it',
  (await page.evaluate(() => window.wirecad.dialog.operandNode('plane'))) === 'mid',
  String(await page.evaluate(() => window.wirecad.dialog.operandNode('plane'))),
);
await settle();
const halves = await page.evaluate(() => window.wirecad.meshes().filter((m) => m.kind === 'solid').length);
check('and the preview splits the block in two', halves === 2, `${halves} solids`);
if (shots !== null) await page.screenshot({ path: `${shots}/picking-split.png` });
await cancel();

// ------------------------------------------------------------ the profiles
console.log('');
console.log('sketches clicked where a profile is asked for:');

// An L that closes nothing, beside the block, for a surface.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.addNode('sketch.constrained', {
    id: 'curve',
    label: 'Curve',
    inputs: {
      points: [80, 0, 120, 0, 120, 30],
      entities: [
        ['line', 0, 1],
        ['line', 1, 2],
      ],
      constraints: [],
      dims: [],
    },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'curve', port: 'plane' });
  window.wirecad.select(null);
});
await settle();
await page.evaluate(() => window.wirecad.viewport.isometricView());
await page.waitForTimeout(300);

await openTab('Surface');
await page.getByRole('button', { name: 'Extrude Surface', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 5_000 });
await settle();

const onLine = await page.evaluate(() => window.wirecad.viewport.screenPositionOf({ x: 100, y: 0, z: 0 }));
await page.mouse.move(onLine.x, onLine.y);
await page.waitForTimeout(200);
check(
  'the curve lights under the pointer',
  (await page.evaluate(() => window.wirecad.viewport.hoveredSketchShown())) === 'curve/profile',
  String(await page.evaluate(() => window.wirecad.viewport.hoveredSketchShown())),
);
if (shots !== null) await page.screenshot({ path: `${shots}/picking-curve-hover.png` });
await clickView(onLine, 'the open curve');
check(
  'clicking its line gives Extrude Surface the curve',
  (await page.evaluate(() => window.wirecad.dialog.operandNode('profile'))) === 'curve',
  String(await page.evaluate(() => window.wirecad.dialog.operandNode('profile'))),
);
await cancel();

// The block's own profile has been extruded, so it is off screen. Asked for
// a profile, it comes back to be clicked.
await openTab('Solid');
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await dialog.waitFor({ state: 'visible', timeout: 5_000 });
await settle();
const profileId = await page.evaluate(
  () => window.wirecad.graph.allNodes().find((n) => n.label === 'Body profile')?.id ?? null,
);
const pinned = await page.evaluate(() => window.wirecad.meshes().filter((m) => m.kind === 'sketch').map((m) => m.nodeId));
check(
  'an extruded sketch is put back on screen while a profile is asked for',
  pinned.includes(profileId),
  JSON.stringify(pinned),
);
// Its corner region, beyond the bore, seen through the block it was extruded into.
const onRegion = await page.evaluate(() => window.wirecad.viewport.screenPositionOf({ x: 5, y: 5, z: 0 }));
await clickView(onRegion, 'the extruded profile');
check(
  'and clicking it gives Extrude that sketch',
  (await page.evaluate(() => window.wirecad.dialog.operandNode('profile'))) === profileId,
  String(await page.evaluate(() => window.wirecad.dialog.operandNode('profile'))),
);
await cancel();
await settle();
const after = await page.evaluate(() => window.wirecad.meshes().filter((m) => m.kind === 'sketch').map((m) => m.nodeId));
check('and goes again once the dialog closes', !after.includes(profileId), JSON.stringify(after));

// ------------------------------------------------------- Structure: hiding
console.log('');
console.log('hiding from the Structure panel:');

const rowFor = (name) => page.locator('#structure .structure-row', { hasText: name });
const blockKey = await page.evaluate(() => document.querySelector('#structure .structure-row')?.dataset.body ?? null);
await rowFor('Body').click({ button: 'right' });
const hide = page.locator('.menu .menu-item', { hasText: 'Hide' });
check('a row’s menu offers Hide', (await hide.count()) === 1, `${await hide.count()} entries`);
await hide.first().click();
await settle();
const hidden = await page.evaluate(() => ({
  shown: window.wirecad.bodies(),
  italic: document.querySelector('#structure .structure-row.structure-hidden')?.textContent ?? null,
}));
check(
  'Hide takes the body off screen and leaves it listed, in italics',
  hidden.italic !== null && !hidden.shown.includes(blockKey),
  JSON.stringify(hidden),
);

await rowFor('Body').click({ button: 'right' });
const show = page.locator('.menu .menu-item', { hasText: 'Show' });
check('and then offers Show', (await show.count()) >= 1, `${await show.count()} entries`);
await show.first().click();
await settle();
const shownAgain = await page.evaluate(
  (key) =>
    document.querySelector('#structure .structure-row.structure-hidden') === null &&
    window.wirecad.bodies().includes(key),
  blockKey,
);
check('Show brings it back', shownAgain, String(shownAgain));

if (pageErrors.length > 0) {
  failures += pageErrors.length;
  console.log('');
  for (const error of pageErrors) console.log(`page error: ${error}`);
} else {
  console.log('');
  console.log('no page errors');
}

await browser.close();
process.exit(failures === 0 ? 0 : 1);
