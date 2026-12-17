/**
 * Checks choosing edges for a fillet or chamfer in the interface: the dialogs
 * ask for edges, a click in the view picks one, and a profile that drove an
 * extrude stays out of the way of the body's lower edges. What the chosen
 * edges become is checked without a browser, in src/nodes/modify.kernel.test.ts.
 *
 *   npm run dev
 *   npm run verify:edges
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
  // A solve already in flight finishes first and reports the previous document,
  // so waiting for one tick can read stale results. Wait for the solver to go
  // quiet instead.
  window.__settle = async () => {
    const before = window.wirecad.solves();
    window.wirecad.solve();
    for (let i = 0; i < 600; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (window.wirecad.solves() <= before) continue;
      const settled = window.wirecad.solves();
      await new Promise((r) => setTimeout(r, 300));
      if (window.wirecad.solves() === settled) return;
    }
    throw new Error('solve did not settle');
  };
});

// Which edges a stored selection finds, before and after the body changes
// under it, and what Fillet and Chamfer then make of them, are checked on the
// real kernel in src/nodes/modify.kernel.test.ts. Here, the way a person
// chooses them: open the Fillet dialog from the toolbar and click an edge in
// the 3D view.
let failures = 0;
console.log('through the toolbar and the viewport:');

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
  await window.__settle();
});

await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Fillet', exact: true }).click();

const dialogText = await page.locator('.feature-dialog').innerText();
const armsEdges = dialogText.includes('Edges') && dialogText.includes('none picked');
console.log(`${armsEdges ? 'PASS' : 'FAIL'}  Fillet dialog asks for edges → ${JSON.stringify(dialogText.split('\n').slice(0, 3))}`);
if (!armsEdges) process.exitCode = 1;

const target = await page.evaluate(() => {
  const edges = window.wirecad.viewport.edgesOf('body/solid') ?? [];
  const vertical = edges.find((e) => Math.abs(e.direction.z) > 0.9);
  return vertical === undefined ? null : window.wirecad.viewport.screenPositionOf(vertical.midpoint);
});

if (target === null) {
  console.log('FAIL  no vertical edge to click');
  process.exitCode = 1;
} else {
  await page.mouse.click(target.x, target.y);
  const afterClick = await page.locator('.feature-dialog').innerText();
  const picked = /1 edge of/.test(afterClick);
  console.log(`${picked ? 'PASS' : 'FAIL'}  clicking an edge selects it → ${afterClick.split('\n')[1] ?? ''}`);
  if (!picked) process.exitCode = 1;

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const built = await page.evaluate(async () => {
    await window.__settle();
    const { graph } = window.wirecad;
    const types = graph.allNodes().map((n) => n.type);
    const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
    const held = fillet === undefined ? [] : graph.inputValue(fillet.id, 'edges');
    const report = window.wirecad.reports().find((r) => r.nodeId === fillet?.id);
    return { types, held: Array.isArray(held) ? held : [], error: report?.error ?? null };
  });
  // The fillet keeps its edges itself, and no Edge Selection node is made
  // beside it. The body is named, so the edge is kept by the faces either
  // side (`docs/naming.md`), then the seven numbers that say where it was.
  const heldName = built.held[0];
  const madeNodes =
    !built.types.includes('edge.selection') &&
    built.types.includes('solid.fillet') &&
    built.held.length === 8 &&
    typeof heldName === 'string' &&
    /^\{.+\|.+\}$/.test(heldName) &&
    built.held.slice(1).every((entry) => typeof entry === 'number') &&
    built.error === null;
  console.log(`${madeNodes ? 'PASS' : 'FAIL'}  Create builds a fillet holding its edge, by name → ${built.error ?? `${built.types.join(', ')}; ${JSON.stringify(built.held)}`}`);
  if (!madeNodes) process.exitCode = 1;
}

// Chamfer asks for its edges the same way.
console.log('');
console.log('chamfer:');

await page.getByRole('button', { name: 'Chamfer', exact: true }).click();
const chamDialog = await page.locator('.feature-dialog').innerText();
const chamUi = chamDialog.includes('Chamfer') && chamDialog.includes('Edges') && chamDialog.includes('Distance');
console.log(`${chamUi ? 'PASS' : 'FAIL'}  Chamfer dialog asks for edges → ${JSON.stringify(chamDialog.split('\n').slice(0, 4))}`);
if (!chamUi) process.exitCode = 1;
await page.getByRole('button', { name: 'Cancel' }).click();

// The profile that drove an extrude used to stay on screen, so its outline sat
// on top of the body's lower edges and swallowed clicks meant for them.
console.log('');
console.log('profile visibility:');

const vis = await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40 } });
  graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'body', port: 'profile' });
  await window.__settle();
  const hiddenByDefault = !window.wirecad.visible().includes('rect');

  graph.setVisibility('rect', true);
  await window.__settle();
  const shownWhenPinned = window.wirecad.visible().includes('rect');

  graph.setVisibility('rect', false);
  await window.__settle();
  const hiddenWhenPinned = !window.wirecad.visible().includes('rect');

  graph.setVisibility('rect', undefined);
  await window.__settle();
  return { hiddenByDefault, shownWhenPinned, hiddenWhenPinned };
});

for (const [name, ok] of [
  ['an extruded profile hides itself     ', vis.hiddenByDefault],
  ['the eye can force it back on         ', vis.shownWhenPinned],
  ['and can force a body off             ', vis.hiddenWhenPinned],
]) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) process.exitCode = 1;
}

await page.getByRole('button', { name: 'Fillet', exact: true }).click();
const lower = await page.evaluate(() => {
  const edges = window.wirecad.viewport.edgesOf('body/solid') ?? [];
  // A bottom edge: horizontal, and sitting at the base of the bounding box.
  const found = edges.find((e) => Math.abs(e.direction.z) < 0.1 && e.fraction.z < 0.01);
  return found === undefined ? null : window.wirecad.viewport.screenPositionOf(found.midpoint);
});

if (lower === null) {
  console.log('FAIL  no lower edge found to click');
  process.exitCode = 1;
} else {
  await page.mouse.click(lower.x, lower.y);
  const text = await page.locator('.feature-dialog').innerText();
  const ok = /1 edge of/.test(text) && !/not on a solid/.test(text);
  console.log(`${ok ? 'PASS' : 'FAIL'}  a lower edge selects → ${text.split('\n').slice(1, 3).join(' | ')}`);
  if (!ok) process.exitCode = 1;
}
await page.getByRole('button', { name: 'Cancel' }).click();

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
