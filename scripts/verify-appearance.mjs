/**
 * Checks a body's colour: picked from its swatch in the Structure panel, it
 * is the colour the body is drawn in, marked on the node it was born at, kept
 * through a feature built on it, undone in one step, kept over a reload, and
 * handed back from the menu.
 *
 *   npm run dev
 *   npm run verify:appearance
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

const helpers = () => {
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
  window.__idOf = (label) => {
    const node = window.wirecad.graph.allNodes().find((n) => (n.label ?? n.type) === label);
    return node?.id ?? null;
  };
  /**
   * The colour every body on screen is drawn in, read off its material rather
   * than taken from what the viewport says it asked for.
   */
  window.__drawn = () => {
    const out = {};
    for (const [key, mesh] of window.wirecad.viewport.meshes) {
      if (!mesh.visible) continue;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const base = materials[0];
      if (base?.color === undefined || base.transparent) continue;
      out[key] = `#${base.color.getHexString()}`;
    }
    return out;
  };
  window.__swatches = () =>
    [...document.querySelectorAll('#structure .structure-swatch')].map((s) => {
      const [r, g, b] = getComputedStyle(s).backgroundColor.match(/\d+/g).map(Number);
      return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    });
  window.__dots = () =>
    [...window.wirecad.editor.container.ownerDocument.querySelectorAll('.node-colour')].map(
      (dot) => dot.closest('.node')?.dataset.nodeId,
    );
};

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
await page.evaluate(helpers);
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  window.wirecad.select(null);
  await window.__settle();
});

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

/** Clicks the first body's swatch, and picks a colour in what it opened. */
const pickFromSwatch = async (colour) => {
  const swatch = page.locator('#structure .structure-swatch').first();
  const box = await swatch.boundingBox();
  if (box === null) throw new Error('no swatch in the Structure panel');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const reaches = await page.evaluate(
    ([px, py]) => document.elementFromPoint(px, py)?.classList.contains('structure-swatch') ?? false,
    [x, y],
  );
  if (!reaches) throw new Error('a click on the swatch would land on something else');
  await page.mouse.click(x, y);
  // The browser's own picker cannot be driven from here; what it would say
  // is said to the input it opened from, as it would say it.
  const opened = await page.locator('.colour-picker-anchor').count();
  await page.evaluate((value) => {
    const input = document.querySelector('.colour-picker-anchor');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, colour);
  await page.waitForTimeout(300);
  return opened;
};

// ------------------------------------------------------------ picking one

const before = await page.evaluate(() => window.__drawn());
check('orange to begin with      ', Object.values(before).every((c) => c === '#ff9900') && Object.keys(before).length === 1, JSON.stringify(before));

const solvesBefore = await page.evaluate(() => window.wirecad.solves());
const opened = await pickFromSwatch('#3366ff');
await page.waitForTimeout(700);
const solvesAfter = await page.evaluate(() => window.wirecad.solves());
check('the swatch opens a picker ', opened === 1, `${opened} picker inputs`);
const picked = await page.evaluate(() => window.__drawn());
check('the body takes the colour ', Object.values(picked).length === 1 && Object.values(picked)[0] === '#3366ff', JSON.stringify(picked));
check(
  'and so does its swatch    ',
  (await page.evaluate(() => window.__swatches()))[0] === '#3366ff',
  JSON.stringify(await page.evaluate(() => window.__swatches())),
);
check(
  'kept where it was born    ',
  JSON.stringify(await page.evaluate(() => window.__dots())) ===
    JSON.stringify([await page.evaluate(() => window.__idOf('Body'))]) &&
    (await page.evaluate(() => window.wirecad.graph.getNode(window.__idOf('Body')).appearance?.colour)) === '#3366ff',
  `dots on ${JSON.stringify(await page.evaluate(() => window.__dots()))}`,
);
check('without a solve           ', solvesAfter === solvesBefore, `${solvesAfter - solvesBefore} solves`);
if (process.env.SHOT !== undefined) await page.screenshot({ path: process.env.SHOT });

// --------------------------------------------- carried through a feature

await page.evaluate(() => window.wirecad.select(window.__idOf('Bore')));
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Move', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible' });
await page.locator('.feature-dialog input[type=number]').nth(0).fill('30');
await page.waitForTimeout(400);
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(500);
await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
});
const moved = await page.evaluate(() => window.__drawn());
const moveId = await page.evaluate(() => window.__idOf('solid.move'));
check(
  'kept through a Move       ',
  Object.keys(moved).length === 1 && Object.keys(moved)[0].startsWith(`${moveId}/`) && Object.values(moved)[0] === '#3366ff',
  JSON.stringify(moved),
);

// ------------------------------------------------------------ undone

await page.keyboard.press('Control+z'); // the Move
await page.keyboard.press('Control+z'); // the colour
await page.evaluate(() => window.__settle());
const undone = await page.evaluate(() => window.__drawn());
check('undone in one step        ', Object.values(undone).length === 1 && Object.values(undone)[0] === '#ff9900', JSON.stringify(undone));
await page.keyboard.press('Control+Shift+z');
await page.evaluate(() => window.__settle());
const redone = await page.evaluate(() => window.__drawn());
check('and redone                ', Object.values(redone)[0] === '#3366ff', JSON.stringify(redone));

// ------------------------------------------------------------ reloaded

await page.waitForTimeout(1000); // autosave
await page.reload({ waitUntil: 'domcontentloaded' });
await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
await page.evaluate(helpers);
await page.evaluate(() => window.__settle());
const reloaded = await page.evaluate(() => window.__drawn());
check('kept over a reload        ', Object.values(reloaded)[0] === '#3366ff', JSON.stringify(reloaded));

// ------------------------------------------------- handed back from the menu

const row = page.locator('#structure .structure-row').first();
await row.click({ button: 'right' });
const entries = await page.locator('.menu-item, [role=menuitem]').allTextContents();
const reset = page.getByText('Default colour', { exact: false }).first();
const offered = (await reset.count()) > 0;
check('the menu offers it back   ', offered, entries.join(' · ').slice(0, 160));
if (offered) {
  await reset.click();
  await page.waitForTimeout(300);
}
const handedBack = await page.evaluate(() => window.__drawn());
check('and hands it back         ', Object.values(handedBack)[0] === '#ff9900', JSON.stringify(handedBack));

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
