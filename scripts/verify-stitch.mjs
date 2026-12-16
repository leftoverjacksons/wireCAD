/**
 * Checks Stitch from the Surface tab: surfaces clicked one after another are
 * taken, a second click drops one, the sewn result is previewed before Create
 * and replaces what it sewed after; and closed up by more surfaces wired in
 * the graph, where a spare slot is always waiting, it becomes a solid.
 *
 *   npm run dev
 *   npm run verify:stitch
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

// ------------------------------------------- two surfaces, clicked in turn

// Two walls 10 high, an L each, that together go round a 40 × 20 rectangle:
// sewn, an open tube of four faces, 1200 mm² of it.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  const wall = (id, label, points) => {
    graph.addNode('sketch.constrained', {
      id: `${id}-curve`,
      inputs: { points, entities: [['line', 0, 1], ['line', 1, 2]], constraints: [], dims: [] },
    });
    graph.addNode('solid.extrude', { id, label, inputs: { distance: 10, operation: 'New surface' } });
    graph.connect({ node: 'xy', port: 'plane' }, { node: `${id}-curve`, port: 'plane' });
    graph.connect({ node: `${id}-curve`, port: 'profile' }, { node: id, port: 'profile' });
  };
  wall('near', 'Near', [0, 0, 40, 0, 40, 20]);
  wall('far', 'Far', [40, 20, 0, 20, 0, 0]);
  window.wirecad.select(null);
  await window.__settle();
});

/** Where a body can be clicked: the first of the points that reaches it. */
const clickable = (body, candidates) =>
  page.evaluate(
    ({ body, candidates }) => {
      for (const point of candidates) {
        window.wirecad.viewport.camera?.updateMatrixWorld?.();
        const at = window.wirecad.viewport.screenPositionOf(point);
        const on = document.elementFromPoint(at.x, at.y)?.tagName ?? null;
        const hit = window.wirecad.viewport.faceAt(at.x, at.y)?.body ?? null;
        // An origin square in front of the body takes the click before it.
        const square = window.wirecad.viewport.datumAt(at.x, at.y);
        if (on === 'CANVAS' && hit === body && square === null) return at;
      }
      return null;
    },
    { body, candidates },
  );

await openTab('Surface');
const button = page.getByRole('button', { name: 'Stitch', exact: true });
check('Stitch is on the Surface tab', (await button.count()) === 1, `${await button.count()} buttons`);
await button.click();
await dialog.waitFor({ state: 'visible', timeout: 10_000 });

// Each point is found just before it is clicked. The Surface tab's toolbar is
// not the Solid tab's height, and the camera frames the view below whichever
// is up; and the first pick's preview takes that surface off screen, which
// resizes the origin squares, so one may then stand in front of the second.
// Each wall has a leg in an origin plane, where the square and the wall tie
// for the click; the legs clear of them are tried first.
const near = await clickable('near/solid', [
  { x: 40, y: 10, z: 5 },
  { x: 20, y: 0, z: 5 },
]);
if (near === null) throw new Error('no clear click on the near surface');
const chip = () => row('Surfaces').locator('.feature-chip').textContent();
await page.mouse.click(near.x, near.y);
await page.waitForTimeout(300);
await page.evaluate(() => window.__settle());
const far = await clickable('far/solid', [
  { x: 20, y: 20, z: 5 },
  { x: 30, y: 20, z: 8 },
  { x: 10, y: 20, z: 8 },
  { x: 0, y: 10, z: 5 },
]);
if (far === null) throw new Error('no clear click on the far surface');
await page.mouse.click(far.x, far.y);
await page.waitForTimeout(300);
check('clicking one surface then another takes both', (await chip()) === '2 bodies', await chip());

// The preview takes what it sews off screen, so the second is dropped from
// the dialog's list of them; clicked in the view again, it is back.
const listed = await row('Surfaces').locator('.feature-picked').allTextContents();
await row('Surfaces').locator('.feature-picked').nth(1).locator('.feature-drop').click();
await page.waitForTimeout(300);
const dropped = await chip();
await page.evaluate(() => window.__settle());
const back = await clickable('far/solid', [
  { x: 20, y: 20, z: 5 },
  { x: 30, y: 20, z: 8 },
  { x: 10, y: 20, z: 8 },
  { x: 0, y: 10, z: 5 },
]);
if (back !== null) await page.mouse.click(back.x, back.y);
await page.waitForTimeout(300);
check(
  'each is listed and can be dropped, and clicked again it is back',
  listed.join() === 'Near×,Far×' && dropped !== '2 bodies' && (await chip()) === '2 bodies',
  `${listed.join()} · ${dropped} → ${await chip()}`,
);

await page.evaluate(() => window.__settle());
const previewed = await page.evaluate(() => ({ bodies: window.__bodies(), errors: window.__errors() }));
check(
  'it shows the sewn surface before Create, in place of the two',
  previewed.bodies.length === 1 && previewed.bodies[0].kind === 'sheet',
  previewed.errors[0] ?? JSON.stringify(previewed.bodies.map((b) => `${b.node}:${b.kind}`)),
);
if (shots !== null) await page.screenshot({ path: `${shots}/stitch-preview.png` });

await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
const made = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'surface.stitch');
  return {
    wired: node === undefined ? [] : graph.incomingEdges(node.id).map((e) => `${e.from.node}→${e.to.port}`).sort(),
    slots: node === undefined ? [] : graph.schemaOf(node.id).inputs.filter((p) => p.type === 'geometry').map((p) => p.id),
    report: window.wirecad.reports().find((r) => r.nodeId === node?.id) ?? null,
    bodies: window.__bodies(),
    errors: window.__errors(),
    listed: [...document.querySelectorAll('#structure .structure-row')].map(
      (r) => `${r.querySelector('.structure-name')?.textContent}:${r.querySelector('.structure-kind')?.textContent}`,
    ),
  };
});
check(
  'each surface is wired to a slot of its own, with one spare',
  made.wired.join() === 'far→surface2,near→surface1' && made.slots.join() === 'surface1,surface2,surface3',
  `${made.wired.join()} · ${made.slots.join()}`,
);
check(
  'one open surface is left, named for the first',
  made.bodies.length === 1 && made.bodies[0].kind === 'sheet' && made.listed.join() === 'Near:Surface',
  made.errors[0] ?? `${made.bodies.map((b) => `${b.node}:${b.kind}`).join()} · ${made.listed.join()}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/stitch-made.png` });

// ------------------------------------------------- closed up, it is a solid

// Two caps, wired in the graph: the slot the last one went into grew another.
const closed = await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const stitch = graph.allNodes().find((n) => n.type === 'surface.stitch').id;
  graph.addNode('sketch.rectangle', { id: 'cap-rect', inputs: { width: 40, height: 20 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'cap-rect', port: 'plane' });
  graph.addNode('solid.extrude', { id: 'slab', inputs: { distance: 10 } });
  graph.connect({ node: 'cap-rect', port: 'profile' }, { node: 'slab', port: 'profile' });
  graph.addNode('surface.copyface', { id: 'bottom', inputs: { fx: 0.5, fy: 0.5, fz: 0, area: 800 } });
  graph.addNode('surface.copyface', { id: 'top', inputs: { fx: 0.5, fy: 0.5, fz: 1, area: 800 } });
  graph.connect({ node: 'slab', port: 'solid' }, { node: 'bottom', port: 'solid' });
  graph.connect({ node: 'slab', port: 'solid' }, { node: 'top', port: 'solid' });
  graph.connect({ node: 'bottom', port: 'surface' }, { node: stitch, port: 'surface3' });
  graph.connect({ node: 'top', port: 'surface' }, { node: stitch, port: 'surface4' });
  // The slab only lends its faces; out of sight, the result is easy to read.
  graph.setVisibility('slab', false);
  await window.__settle();
  return {
    slots: graph.schemaOf(stitch).inputs.filter((p) => p.type === 'geometry').length,
    body: window.__bodies().find((b) => b.node === stitch) ?? null,
    errors: window.__errors(),
  };
});
check('wiring the spare slot grows another', closed.slots === 5, `${closed.slots} slots`);
check(
  'closed by two caps, it is a 40 × 20 × 10 solid',
  closed.body !== null && closed.body.kind === 'solid' && Math.abs(closed.body.volume - 8000) < 1,
  closed.errors[0] ?? JSON.stringify(closed.body),
);
if (shots !== null) await page.screenshot({ path: `${shots}/stitch-closed.png` });

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
