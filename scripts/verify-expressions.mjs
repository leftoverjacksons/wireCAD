/**
 * Checks an Expression node as a person uses it: added from the graph's
 * right-click menu, its formula typed with a parameter's name completed by
 * Tab, its parameters linked by avatars made beside it, a feature following
 * when a parameter changes, a renamed parameter carried into the formula, and
 * its avatars going when it is deleted.
 *
 *   npm run dev
 *   npm run verify:expressions
 */
import { chromium } from 'playwright';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.SHOTS_DIR ?? null;

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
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
  window.__width = () => {
    const mesh = window.wirecad.meshes().find((m) => m.nodeId === 'plate');
    if (mesh === undefined) return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      lo = Math.min(lo, mesh.positions[i]);
      hi = Math.max(hi, mesh.positions[i]);
    }
    return hi - lo;
  };
  // A plate whose width is to be driven: 40 deep, 5 thick.
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('sketch.rectangle', { id: 'r', inputs: { width: 10, height: 40 } });
  graph.addNode('solid.extrude', { id: 'plate', label: 'Plate', inputs: { distance: 5 } });
  graph.connect({ node: 'r', port: 'profile' }, { node: 'plate', port: 'profile' });
});
await page.evaluate(() => window.__settle());

const choose = (action) => page.locator(`.menu-item[data-action="${action}"]`).click();

/**
 * A point on the editor's empty background with room for a node below and to
 * its right, and `left` pixels of room to its left: a person puts a node
 * somewhere clear, not on top of the last one. Every point is checked.
 */
const emptyPoint = (left = 0) =>
  page.evaluate((left) => {
    const editor = document.getElementById('node-editor');
    const rect = editor.getBoundingClientRect();
    const clear = (x, y) => {
      const hit = document.elementFromPoint(x, y);
      return (
        hit !== null &&
        editor.contains(hit) &&
        hit.closest('.node, [data-group-id], .editor-hud, button') === null &&
        hit.tagName !== 'path'
      );
    };
    const roomy = (x, y) => {
      for (let dx = -left; dx <= 240; dx += 20)
        for (let dy = 0; dy <= 90; dy += 15) if (!clear(x + dx, y + dy)) return false;
      return true;
    };
    for (let y = rect.top + 30; y < rect.bottom - 95; y += 10) {
      for (let x = rect.left + 10 + left; x < rect.right - 245; x += 10) if (roomy(x, y)) return { x, y };
    }
    return null;
  }, left);

const addFromMenu = async (action, left = 0) => {
  const at = (await emptyPoint(left)) ?? (await emptyPoint(0));
  if (at === null) throw new Error('no empty background in the node editor to right-click');
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator('.menu').waitFor({ state: 'visible' });
  await choose(action);
};

const addParameter = async (name, value) => {
  await addFromMenu('math.number');
  await page.locator('.node-rename').waitFor({ state: 'visible' });
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  const id = await page.evaluate((name) => window.wirecad.graph.allNodes().find((n) => n.label === name)?.id, name);
  const field = page.locator(`.node[data-node-id="${id}"] input.port-value`);
  await field.fill(String(value));
  return id;
};

const width = await addParameter('Width', 50);
const clearance = await addParameter('Lid clearance', 2);

// ----------------------------------------------------------- typing a formula

// Its feeders are placed to its left: room there keeps them in the picture,
// but nothing checked needs it, and where the parameters landed decides
// whether there is any.
await addFromMenu('math.expression', 340);
const focused = await page.evaluate(() => document.activeElement?.classList.contains('port-formula') === true);
check('a new Expression opens into its formula', focused, String(focused));
await page.keyboard.type('width + 2*lid_c');
await page.keyboard.press('Tab');
const completed = await page.evaluate(() => document.activeElement?.value);
check('Tab completes a parameter’s name', completed === 'width + 2*lid_clearance', completed);
await page.keyboard.press('Enter');

const linked = await page.evaluate(
  ({ width, clearance }) => {
    const { graph } = window.wirecad;
    const expression = graph.allNodes().find((n) => n.type === 'math.expression');
    const feeding = {};
    for (const edge of graph.incomingEdges(expression.id)) {
      const from = graph.getNode(edge.from.node);
      const source = from.type === 'math.avatar' ? graph.incomingEdge(from.id, 'value')?.from.node : from.id;
      feeding[edge.to.port] = source === width ? 'Width' : source === clearance ? 'Lid clearance' : source;
    }
    const drawn = [...document.querySelectorAll('path.wire')].filter(
      (p) => !p.classList.contains('wire-avatar') && getComputedStyle(p).display !== 'none',
    ).length;
    return { id: expression.id, feeding, drawn };
  },
  { width, clearance },
);
check(
  'its names are linked to their parameters through avatars made for them',
  linked.feeding.width === 'Width' && linked.feeding.lid_clearance === 'Lid clearance',
  JSON.stringify(linked.feeding),
);
check('the feeder wires are drawn', linked.drawn >= 3, `${linked.drawn} wires drawn`);

// The feature reads the expression. Wired through the graph: the linking is
// what is under test, and dragging a wire is verify:menu's business.
await page.evaluate((id) => {
  window.wirecad.history.capture();
  window.wirecad.graph.connect({ node: id, port: 'result' }, { node: 'r', port: 'width' });
}, linked.id);
await page.evaluate(() => window.__settle());
const driven = await page.evaluate(() => window.__width());
check('a feature wired from it takes its value', Math.abs(driven - 54) < 1e-6, `plate width ${driven}`);

await page.locator(`.node[data-node-id="${clearance}"] input.port-value`).fill('3');
await page.evaluate(() => window.__settle());
const followed = await page.evaluate(() => window.__width());
check('changing a parameter changes the feature', Math.abs(followed - 56) < 1e-6, `plate width ${followed}`);
if (shots !== null) await page.screenshot({ path: `${shots}/expressions.png` });

// A value changes no wiring, so dragging a slider must leave every node where
// it is. It did not: each step laid the graph out again, and the plan, which
// starts from where nodes are, moved them.
const places = () =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.node[data-node-id]')].map((n) => [
        n.dataset.nodeId,
        `${n.style.left},${n.style.top}`,
      ]),
    ),
  );
// The glide from the edits above has to finish before there is a rest to keep.
let still = await places();
for (let tries = 0; tries < 40; tries++) {
  await page.waitForTimeout(250);
  const now = await places();
  if (JSON.stringify(now) === JSON.stringify(still)) break;
  still = now;
}
for (const value of [1, 1.5, 2.5, 3]) {
  await page.evaluate((value) => {
    const range = [...document.querySelectorAll('input[type=range]')].at(-1);
    range.value = String(value);
    range.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  await page.waitForTimeout(300);
}
await page.evaluate(() => window.__settle());
await page.waitForTimeout(800);
const after = await places();
const moved = Object.keys(still).filter((id) => still[id] !== after[id]);
check(
  'dragging a parameter’s slider moves no node',
  moved.length === 0,
  `${moved.length} of ${Object.keys(still).length} moved` +
    moved.map((id) => ` ${id}: ${still[id]} → ${after[id]}`).join(';'),
);

// ---------------------------------------- an expression's result, elsewhere

// Named, an expression is a derived value: an avatar of it shows its result
// where it is used, worked out at once, and follows what it reads.
await page.locator(`.node[data-node-id="${linked.id}"] .node-title`).dblclick();
await page.locator('.node-rename').fill('Lid width');
await page.keyboard.press('Enter');
await page.locator(`.node[data-node-id="${linked.id}"] .node-header`).click({ button: 'right' });
await page.locator('.menu').waitFor({ state: 'visible' });
await choose('avatar');
const shownAvatar = await page.evaluate((id) => {
  const { graph } = window.wirecad;
  const avatar = graph
    .allNodes()
    .find((n) => n.type === 'math.avatar' && graph.incomingEdge(n.id, 'value')?.from.node === id);
  return avatar?.id ?? null;
}, linked.id);
const readout = () => page.locator(`.node[data-node-id="${shownAvatar}"] .port-readout`).textContent({ timeout: 2000 });
const before = await readout();
const title = await page.locator(`.node[data-node-id="${shownAvatar}"] .node-title`).textContent();
await page.locator(`.node[data-node-id="${clearance}"] input.port-value`).fill('2.5');
const after2 = await readout();
await page.locator(`.node[data-node-id="${clearance}"] input.port-value`).fill('3');
await page.evaluate(() => window.__settle());
check(
  'an avatar of a named expression shows its result, and follows a parameter',
  shownAvatar !== null && title === 'Lid width' && before === '56' && after2 === '55',
  JSON.stringify({ title, before, after: after2 }),
);
if (shots !== null) await page.screenshot({ path: `${shots}/expression-avatar.png` });

// ------------------------------------------------------ renaming a parameter

await page.locator(`.node[data-node-id="${clearance}"] .node-title`).dblclick();
await page.locator('.node-rename').fill('Gap');
await page.keyboard.press('Enter');
const renamed = await page.evaluate((id) => {
  const { graph } = window.wirecad;
  return {
    formula: graph.inputValue(id, 'formula'),
    shown: document.querySelector(`.node[data-node-id="${id}"] .port-formula`)?.value,
    wired: graph.incomingEdge(id, 'gap') !== undefined,
  };
}, linked.id);
await page.evaluate(() => window.__settle());
check(
  'renaming a parameter rewrites the formula and keeps it linked',
  renamed.formula === 'width + 2*gap' && renamed.shown === 'width + 2*gap' && renamed.wired,
  JSON.stringify(renamed),
);
check('and the feature does not move', Math.abs((await page.evaluate(() => window.__width())) - 56) < 1e-6, 'width 56');

const refused = await (async () => {
  await page.locator(`.node[data-node-id="${clearance}"] .node-title`).dblclick();
  await page.locator('.node-rename').fill('WIDTH');
  await page.keyboard.press('Enter');
  return page.evaluate((id) => window.wirecad.graph.getNode(id)?.label, clearance);
})();
check('a name a formula could not tell apart is refused', refused === 'Gap', `label ${refused}`);

// ------------------------------------------------------ editing the formula

const field = page.locator(`.node[data-node-id="${linked.id}"] .port-formula`);
await field.fill('width / 2');
await page.keyboard.press('Enter');
const edited = await page.evaluate((id) => {
  const { graph } = window.wirecad;
  return {
    ports: graph.schemaOf(id).inputs.map((p) => p.id),
    // The ones feeding it; the avatar made of its result is not among them.
    avatars: graph.incomingEdges(id).filter((e) => graph.getNode(e.from.node)?.type === 'math.avatar').length,
  };
}, linked.id);
await page.evaluate(() => window.__settle());
check(
  'a name dropped from the formula takes its port and its avatar with it',
  edited.ports.join() === 'formula,width' && edited.avatars === 1,
  JSON.stringify(edited),
);
check(
  'the feature follows the new formula',
  Math.abs((await page.evaluate(() => window.__width())) - 25) < 1e-6,
  'width 25',
);

await page.keyboard.press('Control+z');
await page.evaluate(() => window.__settle());
const undone = await page.evaluate((id) => window.wirecad.graph.inputValue(id, 'formula'), linked.id);
check('the edit is one undo step', undone === 'width + 2*gap', String(undone));

// ------------------------------------------------------------- deleting it

await page.locator(`.node[data-node-id="${linked.id}"] .node-header`).click({ button: 'right' });
await page.locator('.menu').waitFor({ state: 'visible' });
await choose('delete');
const left = await page.evaluate(() => ({
  expressions: window.wirecad.graph.allNodes().filter((n) => n.type === 'math.expression').length,
  avatars: window.wirecad.graph.allNodes().filter((n) => n.type === 'math.avatar').length,
  parameters: window.wirecad.graph.allNodes().filter((n) => n.type === 'math.number').length,
}));
check(
  'deleting the expression takes its avatars, and leaves the parameters',
  left.expressions === 0 && left.avatars === 0 && left.parameters === 2,
  JSON.stringify(left),
);

check('no page errors', pageErrors.length === 0, pageErrors.join(' | ') || 'none');
await browser.close();
if (failures > 0) {
  console.log(`${failures} failed`);
  process.exit(1);
}
