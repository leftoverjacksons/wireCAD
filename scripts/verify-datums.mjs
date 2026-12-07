/**
 * Checks the three planes through the origin: that they are drawn, that
 * clicking one means that plane, that a body in front of one takes the click
 * instead, and that a plane picked this way feeds whatever is asking for one.
 * And that a plane the design makes, lying exactly in a face, leaves that face
 * one colour rather than fighting it for the depth test triangle by triangle.
 *
 *   npm run dev
 *   npm run verify:datums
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

let failures = 0;
const check = (name, ok, extra) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${extra}`);
};

// The starter model: a bored block in the +X +Y +Z octant, and no plane node
// anywhere, so every plane here is one the squares made.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  await new Promise((resolve) => setTimeout(resolve, 3000));
});
await page.waitForTimeout(1500);

const planeNodes = () =>
  page.evaluate(() =>
    window.wirecad.graph
      .allNodes()
      .filter((node) => node.type.startsWith('plane.'))
      .map((node) => node.type),
  );

const at = (x, y, z) =>
  page.evaluate(
    ([x, y, z]) => window.wirecad.viewport.screenPositionOf({ x, y, z }),
    [x, y, z],
  );

/**
 * A point on screen that the view itself says is on an origin square, with the
 * canvas exposed there and the point well inside the square's edges.
 *
 * Aiming at a hand-picked model point is not enough: the squares are only 20 mm
 * across round a starter block, and a corner of one is also a corner of the
 * block's silhouette, so whether such a click counts was decided by how a
 * pixel happened to round — and changed when the framing did.
 */
const pointOnSquare = (axis, place) =>
  page.evaluate(
    ([axis, place]) => {
      const view = window.wirecad.viewport;
      for (let a = -8; a <= 8; a += 1) {
        for (let b = -8; b <= 8; b += 1) {
          const model =
            place === 'xy' ? { x: a, y: b, z: 0 } : place === 'yz' ? { x: 0, y: a, z: b } : { x: a, y: 0, z: b };
          const at = view.screenPositionOf(model);
          if (document.elementFromPoint(at.x, at.y) !== view.canvas) continue;
          if (view.datumAt(at.x, at.y) === axis) return at;
        }
      }
      return null;
    },
    [axis, place],
  );

console.log('the origin planes:');
check('a fresh model has none    ', (await planeNodes()).length === 0, (await planeNodes()).join(',') || 'no plane nodes');

// Somewhere on the XY square the block is not in front of.
const onXY = await pointOnSquare('xy', 'xy');
if (onXY === null) throw new Error('no part of the XY square is showing to click');
await page.mouse.click(onXY.x, onXY.y);
await page.waitForTimeout(600);

check('clicking one makes it    ', (await planeNodes()).join(',') === 'plane.xy', (await planeNodes()).join(',') || 'none');
check(
  'and it is what is selected',
  await page.evaluate(() => {
    const selected = document.querySelector('.node-selected .node-title');
    return selected?.textContent ?? '';
  }).then((label) => label.includes('XY')),
  await page.evaluate(() => document.querySelector('.node-selected .node-title')?.textContent ?? 'nothing selected'),
);

// Again: the document already has that plane, so it is the one already there.
await page.mouse.click(onXY.x, onXY.y);
await page.waitForTimeout(500);
check('twice does not make two  ', (await planeNodes()).join(',') === 'plane.xy', (await planeNodes()).join(','));

// The XY plane runs under the block. Where the block is in front of it, the
// click belongs to the block.
const behind = await at(30, 20, 0);
await page.mouse.click(behind.x, behind.y);
await page.waitForTimeout(500);
check(
  'a body in front takes it ',
  (await planeNodes()).join(',') === 'plane.xy' &&
    (await page.evaluate(() => document.querySelector('.node-selected .node-title')?.textContent ?? '')) !== 'XY Plane',
  await page.evaluate(() => document.querySelector('.node-selected .node-title')?.textContent ?? 'nothing'),
);

console.log('');
console.log('showing what a plane node is:');

// A plane node makes no geometry. What it is responsible for is the plane, so
// selecting one has to show it — one of the three lights up the square already
// drawn for it, and anything else gets a square of its own where it actually is.
await page.evaluate(() => {
  const plane = window.wirecad.graph.allNodes().find((node) => node.type === 'plane.xy');
  window.wirecad.select(plane.id);
});
await page.waitForTimeout(400);
check(
  'a datum lights its square',
  (await page.evaluate(() => window.wirecad.viewport.selectedPlaneShown())) === 'xy',
  await page.evaluate(() => String(window.wirecad.viewport.selectedPlaneShown())),
);

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const xy = graph.allNodes().find((node) => node.type === 'plane.xy');
  const offset = graph.addNode('plane.offset', { inputs: { distance: 35 } });
  graph.connect({ node: xy.id, port: 'plane' }, { node: offset.id, port: 'plane' });
  window.wirecad.solve();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  window.wirecad.select(offset.id);
  window.__offset = offset.id;
});
await page.waitForTimeout(600);
// Any other plane the design makes is drawn already, whether selected or not,
// and selecting it lights that square rather than drawing a second over it.
check(
  'another lights its own square',
  (await page.evaluate(() => window.wirecad.viewport.selectedPlaneShown())) === 'drawn',
  await page.evaluate(() => String(window.wirecad.viewport.selectedPlaneShown())),
);

await page.evaluate(() => {
  const body = window.wirecad.graph.allNodes().find((node) => node.label === 'Body');
  window.wirecad.select(body.id);
});
await page.waitForTimeout(400);
check(
  'and a body shows none     ',
  (await page.evaluate(() => window.wirecad.viewport.selectedPlaneShown())) === null,
  await page.evaluate(() => String(window.wirecad.viewport.selectedPlaneShown())),
);

// A plane drawn across the model has its own eye: nothing else takes it away.
const offsetId = await page.evaluate(() => window.__offset);
const planeShown = () =>
  page.evaluate((id) => window.wirecad.viewport.designPlanesShown().includes(id), offsetId);
const eye = page.locator(`.node[data-node-id="${offsetId}"] .node-eye`);
await page.evaluate((id) => window.wirecad.editor.reveal(id), offsetId);
await page.waitForTimeout(600);
check('a plane node has an eye    ', (await eye.count()) === 1 && (await planeShown()), `${await eye.count()} eye, drawn ${await planeShown()}`);
await eye.click();
await page.waitForTimeout(1500);
check(
  'which hides the plane      ',
  !(await planeShown()) && (await eye.textContent()) === '○',
  `drawn ${await planeShown()}, eye ${await eye.textContent()}`,
);
await eye.click();
await page.waitForTimeout(1500);
check(
  'and shows it again         ',
  (await planeShown()) && (await eye.textContent()) === '◉',
  `drawn ${await planeShown()}, eye ${await eye.textContent()}`,
);

console.log('');
console.log('sketching on one:');

await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible', timeout: 5_000 });

// The YZ square, wherever it is showing.
const onYZ = await pointOnSquare('yz', 'yz');
if (onYZ === null) throw new Error('no part of the YZ square is showing to click');
await page.mouse.click(onYZ.x, onYZ.y);
await page.waitForTimeout(600);

const armed = await page.evaluate(() => ({
  planes: window.wirecad.graph.allNodes().filter((node) => node.type.startsWith('plane.')).map((n) => n.type),
  operand: document.querySelector('.operand-value')?.textContent ?? '',
}));
check('the dialog takes it      ', armed.planes.includes('plane.yz'), armed.planes.join(','));

await page.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(800);

const wiring = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const sketch = graph.allNodes().find((node) => node.type === 'sketch.constrained');
  if (sketch === undefined) return 'no sketch';
  const edge = graph.incomingEdge(sketch.id, 'plane');
  if (edge === undefined) return 'sketch on nothing';
  return graph.requireNode(edge.from.node).type;
});
check('and the sketch sits on it', wiring === 'plane.yz', wiring);

// The squares are not drawn while a sketch has the view: three planes through
// the middle of what you are drawing are in the way rather than of use.
const whileSketching = await page.evaluate(() => window.wirecad.viewport.datumsShown());
await page.locator('.sketch-panel').getByRole('button', { name: 'Finish', exact: true }).click();
await page.waitForTimeout(600);
const afterwards = await page.evaluate(() => window.wirecad.viewport.datumsShown());

check('hidden while drawing     ', whileSketching === false, String(whileSketching));
check('and back again after     ', afterwards === true, String(afterwards));

// ------------------------------------------- a plane lying in a face

// A plate with three blocks on it, unioned, the blocks standing on an offset
// plane that lies exactly in the plate's top face. The plane used to tie with
// that face in the depth test, and won on some of its triangles and not on
// others: a lavender wedge across the face, from the blocks to the near edge.
console.log('');
console.log('a plane lying in a face:');
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  const block = (id, width, height, u, v, z, depth) => {
    graph.addNode('plane.offset', { id: `${id}Plane`, inputs: { distance: z } });
    graph.connect({ node: 'xy', port: 'plane' }, { node: `${id}Plane`, port: 'plane' });
    graph.addNode('sketch.rectangle', { id: `${id}Rect`, inputs: { width, height, u, v } });
    graph.connect({ node: `${id}Plane`, port: 'plane' }, { node: `${id}Rect`, port: 'plane' });
    graph.addNode('solid.extrude', { id, inputs: { distance: depth } });
    graph.connect({ node: `${id}Rect`, port: 'profile' }, { node: id, port: 'profile' });
  };
  block('plate', 60, 40, 0, 0, 0, 10);
  let base = { node: 'plate', port: 'solid' };
  for (const [id, u] of [['a', 5], ['b', 25], ['c', 45]]) {
    block(id, 10, 10, u, 15, 10, 10);
    graph.addNode('solid.union', { id: `${id}Union` });
    graph.connect(base, { node: `${id}Union`, port: 'base' });
    graph.connect({ node: id, port: 'solid' }, { node: `${id}Union`, port: 'tool' });
    base = { node: `${id}Union`, port: 'result' };
  }
  window.wirecad.select(null);
  const before = window.wirecad.solves();
  window.wirecad.solve();
  for (let i = 0; i < 300; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (window.wirecad.solves() <= before) continue;
    const seen = window.wirecad.solves();
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (window.wirecad.solves() === seen) return;
  }
  throw new Error(`solve did not settle (pending=${window.wirecad.pending()})`);
});
// Long enough for occlusion to settle and fade in.
await page.waitForTimeout(1500);

// Points on the top face, kept clear of the blocks, whose occlusion darkens
// the face near them as it should, and of the plate's outline. The union is
// one body, so a hit on it does not say the face is what was hit: points that
// a block stands in front of on screen are left out too.
const topSamples = await page.evaluate(() => {
  const view = window.wirecad.viewport;
  const near = (x, y, u) => x > u - 6 && x < u + 16 && y > 9 && y < 31;
  const screenBoxes = [5, 25, 45].map((u) => {
    const corners = [];
    for (const x of [u, u + 10]) for (const y of [15, 25]) for (const z of [10, 20]) corners.push(view.screenPositionOf({ x, y, z }));
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    return { left: Math.min(...xs) - 3, right: Math.max(...xs) + 3, top: Math.min(...ys) - 3, bottom: Math.max(...ys) + 3 };
  });
  const behind = (at) => screenBoxes.some((b) => at.x > b.left && at.x < b.right && at.y > b.top && at.y < b.bottom);
  const points = [];
  for (let x = 2; x <= 58; x += 4) {
    for (let y = 2; y <= 38; y += 4) {
      if ([5, 25, 45].some((u) => near(x, y, u))) continue;
      const at = view.screenPositionOf({ x, y, z: 10 });
      if (behind(at) || document.elementFromPoint(at.x, at.y) !== view.canvas) continue;
      if (view.faceAt(at.x, at.y)?.body !== 'cUnion/result') continue;
      points.push({ x: at.x, y: at.y, model: `${x},${y}` });
    }
  }
  return { points, planes: view.designPlanesShown() };
});
const png = await page.screenshot();
const topColours = await page.evaluate(
  async ([data, points]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return points.map((p) => [...context.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data.slice(0, 3)]);
  },
  [png.toString('base64'), topSamples.points],
);
// Against the per-channel median, so one odd triangle cannot set the standard.
const median = [0, 1, 2].map((c) => {
  const sorted = topColours.map((colour) => colour[c]).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
});
const off = topColours
  .map((colour, i) => ({ at: topSamples.points[i].model, colour, by: colour.reduce((sum, v, c) => sum + Math.abs(v - median[c]), 0) }))
  .filter((sample) => sample.by > 12);

check(
  'the plane in it is drawn   ',
  topSamples.planes.includes('aPlane') && topSamples.points.length >= 20,
  `${topSamples.planes.join(',')} · ${topSamples.points.length} points on the face`,
);
check(
  'and the face is one colour ',
  topColours.length >= 20 && off.length === 0,
  off.length === 0
    ? `${topColours.length} points within 12 of rgb(${median.join(',')})`
    : `${off.length} of ${topColours.length} off rgb(${median.join(',')}): ${off.slice(0, 4).map((s) => `(${s.at}) rgb(${s.colour.join(',')})`).join(' ')}`,
);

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
