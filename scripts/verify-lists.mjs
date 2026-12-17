/**
 * Checks that a feature's faces or edges are a list in its dialog: each one
 * listed with a × to drop it, a *pick* button that adds more rather than
 * starting over, and the same list when the feature is reopened — picked
 * again in place, kept on Done and put back on Cancel.
 *
 *   npm run dev
 *   npm run verify:lists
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
  /**
   * Waits for whatever solves are under way to finish, without asking for
   * one: what a click needs on screen has to be asked for by the click
   * before it, as nobody calls solve() for a person.
   */
  window.__quiet = async () => {
    let seen = window.wirecad.solves();
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const now = window.wirecad.solves();
      if (now === seen && !window.wirecad.pending()) return;
      seen = now;
    }
  };
  window.__errors = () => window.wirecad.reports().filter((r) => r.error !== undefined).map((r) => r.error);
});

// A 60 × 40 × 10 block.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy' });
  graph.addNode('sketch.rectangle', { id: 'rect', inputs: { width: 60, height: 40, u: 0, v: 0 } });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'rect', port: 'plane' });
  graph.addNode('solid.extrude', { id: 'block', label: 'Block', inputs: { distance: 10 } });
  graph.connect({ node: 'rect', port: 'profile' }, { node: 'block', port: 'profile' });
  window.wirecad.select(null);
  await window.__settle();
});

const dialog = page.locator('.feature-dialog');
const items = () => dialog.locator('.feature-picked').allTextContents();
const pickButton = () => dialog.locator('.feature-pick', { hasText: /^pick(ing…)?$/ });

/** Clicks a point in the model, failing loudly if something else is over it. */
const clickAt = async (point, what) => {
  const at = await page.evaluate((p) => {
    window.wirecad.viewport.camera?.updateMatrixWorld?.();
    const s = window.wirecad.viewport.screenPositionOf(p);
    return { ...s, on: document.elementFromPoint(s.x, s.y)?.tagName ?? null };
  }, point);
  if (at.on !== 'CANVAS') throw new Error(`${what} is under ${at.on}`);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
};

/** The block's vertical edges, by where they stand. */
const corners = { a: { x: 0, y: 0, z: 5 }, b: { x: 60, y: 0, z: 5 }, c: { x: 60, y: 40, z: 5 }, d: { x: 0, y: 40, z: 5 } };

const editNode = async (type) => {
  const id = await page.evaluate((t) => {
    window.wirecad.editor.frame();
    return window.wirecad.graph.allNodes().find((n) => n.type === t).id;
  }, type);
  await page.waitForTimeout(200);
  await page.locator(`.node[data-node-id="${id}"] .node-header`).click({ button: 'right' });
  await page.locator('.menu').waitFor({ state: 'visible' });
  await page.locator('.menu-item[data-action="edit"]').click();
  await dialog.waitFor({ state: 'visible' });
  await page.evaluate(() => window.__settle());
  await page.waitForTimeout(300);
};

const nodeState = (type) =>
  page.evaluate(
    ({ t }) => {
      const { graph } = window.wirecad;
      const node = graph.allNodes().find((n) => n.type === t);
      const value = (port) => graph.inputValue(node.id, port);
      const lit = [...(window.wirecad.viewport.chosenEdges ?? new Map())].map(([, s]) => s.size);
      return {
        // An edge is seven numbers, after its name where it has one.
        edges: Array.isArray(value('edges')) ? value('edges').filter((entry) => typeof entry === 'number').length / 7 : null,
        faces: [value('nx'), value('ny'), value('nz'), value('rank'), ...(value('faces') ?? [])].join(','),
        lit: lit.reduce((a, b) => a + b, 0),
        errors: window.__errors(),
      };
    },
    { t: type },
  );

// ---------------------------------------------------------------- fillet, new

await page.locator('.toolbar-tabs').getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Fillet', exact: true }).click();
await dialog.waitFor({ state: 'visible' });
await clickAt(corners.a, 'corner a');
await clickAt(corners.b, 'corner b');
check('two edges clicked are listed one by one', (await items()).length === 2, (await items()).join(' | '));

await dialog.locator('.feature-picked').first().locator('.feature-drop').click();
await page.waitForTimeout(300);
check('× drops one, and the other stays', (await items()).length === 1, (await items()).join(' | '));

// Disarmed and armed again, picking adds to what is there.
await pickButton().click();
await pickButton().click();
await clickAt(corners.c, 'corner c');
check('pick again adds rather than starting over', (await items()).length === 2, (await items()).join(' | '));
if (shots !== null) await page.screenshot({ path: `${shots}/lists-fillet-new.png` });
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(600);
await page.evaluate(() => window.__settle());
let fillet = await nodeState('solid.fillet');
check('the fillet takes the two', fillet.edges === 2 && fillet.errors.length === 0, JSON.stringify(fillet));

// ---------------------------------------------------------------- fillet, edit

await editNode('solid.fillet');
let listed = await items();
fillet = await nodeState('solid.fillet');
check(
  'reopened, its edges are listed and lit',
  listed.length === 2 && !listed.some((t) => t.includes('not found')) && fillet.lit === 2,
  `${listed.join(' | ')} · lit ${fillet.lit}`,
);
await dialog.locator('.feature-picked').nth(1).hover();
await page.waitForTimeout(200);
const pointed = await page.evaluate(() => ({
  hovered: window.wirecad.viewport.hoveredEdgeShown()?.edgeIndex ?? null,
  chosen: [...(window.wirecad.viewport.chosenEdges ?? new Map())].flatMap(([, s]) => [...s]),
}));
check(
  'pointing at an entry lights its edge',
  pointed.hovered !== null && pointed.chosen.includes(pointed.hovered),
  JSON.stringify(pointed),
);
await page.mouse.move(5, 790);
await pickButton().click();
await clickAt(corners.d, 'corner d');
listed = await items();
fillet = await nodeState('solid.fillet');
check('an edge picked while editing is added, to the node too', listed.length === 3 && fillet.edges === 3, `${listed.join(' | ')} · node ${fillet.edges}`);
if (shots !== null) await page.screenshot({ path: `${shots}/lists-fillet-edit.png` });
await dialog.locator('.feature-picked').first().locator('.feature-drop').click();
await page.waitForTimeout(300);
await clickAt(corners.d, 'corner d again');
listed = await items();
check('× and a second click each take one out', listed.length === 1, listed.join(' | '));
await dialog.getByRole('button', { name: 'Done', exact: true }).click();
await page.waitForTimeout(500);
await page.evaluate(() => window.__settle());
fillet = await nodeState('solid.fillet');
check('Done keeps the list as edited', fillet.edges === 1 && fillet.errors.length === 0, JSON.stringify(fillet));

await editNode('solid.fillet');
await pickButton().click();
await clickAt(corners.a, 'corner a');
await clickAt(corners.d, 'corner d');
await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
await page.waitForTimeout(500);
await page.evaluate(() => window.__settle());
fillet = await nodeState('solid.fillet');
check('Cancel puts the list back', fillet.edges === 1 && fillet.errors.length === 0, JSON.stringify(fillet));

// ---------------------------------------------------------------- shell

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const f = graph.allNodes().find((n) => n.type === 'solid.fillet');
  graph.removeNode(f.id);
  window.wirecad.select(null);
  await window.__settle();
});
await page.getByRole('button', { name: 'Shell', exact: true }).click();
await dialog.waitFor({ state: 'visible' });
await clickAt({ x: 30, y: 20, z: 10 }, 'the top');
await clickAt({ x: 30, y: 0, z: 5 }, 'the front');
check('two faces clicked are listed one by one', (await items()).length === 2, (await items()).join(' | '));
await pickButton().click();
await pickButton().click();
check('pick again keeps them', (await items()).length === 2, (await items()).join(' | '));
await dialog.getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(600);
await page.evaluate(() => window.__settle());
let shell = await nodeState('solid.shell');
check('the shell opens both', shell.faces.split(',').length === 8 && shell.errors.length === 0, JSON.stringify(shell));

await editNode('solid.shell');
listed = await items();
check('reopened, its faces are listed', listed.length === 2, listed.join(' | '));
await pickButton().click();
// Armed, the body it was built on comes back to be clicked, with no solve
// asked for by anything but the arming.
await page.evaluate(() => window.__quiet());
await clickAt({ x: 60, y: 20, z: 5 }, 'the right side');
await dialog.locator('.feature-picked').first().locator('.feature-drop').click();
await page.waitForTimeout(300);
listed = await items();
shell = await nodeState('solid.shell');
check(
  'faces picked and dropped while editing reach the node',
  listed.length === 2 && shell.faces === '0,-1,0,0,1,0,0,0',
  `${listed.join(' | ')} · node ${shell.faces}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/lists-shell-edit.png` });

for (let i = 0; i < 2; i++) {
  await dialog.locator('.feature-picked').first().locator('.feature-drop').click();
  await page.waitForTimeout(200);
}
await dialog.getByRole('button', { name: 'Done', exact: true }).click();
await page.waitForTimeout(300);
const refused = {
  open: await dialog.isVisible(),
  message: await dialog.locator('.feature-message').textContent(),
};
check('Done with no face left is refused, and says why', refused.open && /at least one face/.test(refused.message ?? ''), JSON.stringify(refused));
await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
await page.waitForTimeout(500);
await page.evaluate(() => window.__settle());
shell = await nodeState('solid.shell');
check('and Cancel brings the two back', shell.faces === '0,0,1,0,0,-1,0,0' && shell.errors.length === 0, JSON.stringify(shell));

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
