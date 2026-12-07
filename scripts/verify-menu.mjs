/**
 * Checks the node editor's context menu: that it says what deleting a node
 * would do before it does it, that a suppressed feature is held back rather
 * than removed, and that renaming, hiding and reopening are where they say.
 *
 *   npm run dev
 *   npm run verify:menu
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
  // The volume of whatever is on screen, from the triangles themselves: the one
  // measure that says whether a feature actually happened.
  window.__volume = async () => {
    await window.__settle();
    let total = 0;
    for (const mesh of window.wirecad.meshes()) {
      if (mesh.kind !== 'solid') continue;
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
      total += Math.abs(signed) / 6;
    }
    return total;
  };
  window.__reset = async () => {
    const { graph } = window.wirecad;
    graph.restore({ version: 1, nodes: [], edges: [] });
    window.wirecad.starter(graph);
    await window.__settle();
  };
});

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

/** Right-click a node's header and read back what the menu offers. */
async function openMenu(label) {
  const id = await page.evaluate((name) => window.__idOf(name), label);
  // The graph lays itself out, so a node added behind the interface's back can
  // be anywhere, including outside the part of the graph on screen. Bring it
  // into view first, as a person would scroll to it.
  await page.evaluate((nodeId) => window.wirecad.editor.reveal(nodeId), id);
  await page.waitForTimeout(450);
  await page.locator(`.node[data-node-id="${id}"] .node-header`).click({ button: 'right' });
  await page.locator('.menu').waitFor({ state: 'visible' });
  return page.evaluate(() => {
    const menu = document.querySelector('.menu');
    return {
      title: menu.querySelector('.menu-title')?.textContent ?? '',
      items: [...menu.querySelectorAll('.menu-item')].map((item) => ({
        action: item.dataset.action,
        label: item.querySelector('.menu-label')?.textContent ?? '',
        detail: item.querySelector('.menu-detail')?.textContent ?? null,
        disabled: item.disabled,
      })),
    };
  });
}

const choose = (action) => page.locator(`.menu-item[data-action="${action}"]`).click();
const entry = (menu, action) => menu.items.find((item) => item.action === action);

// ------------------------------------------------- what the menu says it will do

await page.evaluate(() => window.__reset());

const bore = await openMenu('Bore');
check(
  'the menu names the node   ',
  bore.title === 'Bore',
  `${bore.title} · ${bore.items.map((i) => i.action).join(',')}`,
);
check(
  'suppress says what passes ',
  entry(bore, 'suppress')?.detail === 'hands its Body on untouched' &&
    entry(bore, 'suppress')?.disabled === false,
  entry(bore, 'suppress')?.detail ?? 'missing',
);
check(
  'nothing reads it, so no   ',
  entry(bore, 'delete')?.detail === null && entry(bore, 'delete-branch') === undefined,
  `delete: ${entry(bore, 'delete')?.detail ?? 'nothing said'}`,
);
check(
  'edit reopens what made it ',
  entry(bore, 'edit')?.disabled === false,
  entry(bore, 'edit')?.disabled === false ? 'offered' : 'refused',
);

// A node no dialog built says so rather than sitting there dead.
await page.keyboard.press('Escape');
await page.evaluate(() => {
  window.wirecad.graph.addNode('math.number', { id: 'param', label: 'Parameter' });
});
const parameter = await openMenu('Parameter');
check(
  'and says why when nothing does',
  entry(parameter, 'edit')?.disabled === true &&
    entry(parameter, 'edit')?.detail === 'Nothing here reopens for editing',
  entry(parameter, 'edit')?.detail ?? 'missing',
);
await page.keyboard.press('Escape');
await page.evaluate(() => window.wirecad.graph.removeNode('param'));

// A branch counts only what would have nothing left to read: the bore survives
// losing the body, because its own profile still feeds it.
const bodyProfile = await openMenu('Body profile');
check(
  'a branch counts the lost  ',
  entry(bodyProfile, 'delete-branch')?.detail === '1 node after it goes too',
  entry(bodyProfile, 'delete-branch')?.detail ?? 'not offered',
);
await page.keyboard.press('Escape');

// ------------------------------------------------------- suppressing a feature

const bored = await page.evaluate(() => window.__volume());
await openMenu('Bore');
await choose('suppress');
const suppressed = await page.evaluate(() => window.__volume());
const greyed = await page.evaluate(() => {
  const id = window.__idOf('Bore');
  return document.querySelector(`.node[data-node-id="${id}"]`)?.dataset.suppressed === 'true';
});

// A 60 x 40 x 20 block is 48000 mm3; the bore takes about 4020 of it away.
check(
  'suppressing holds it back ',
  Math.abs(suppressed - 48000) < 400 && bored < suppressed - 3000,
  `${bored.toFixed(0)} mm3 bored → ${suppressed.toFixed(0)} mm3 held back`,
);
check('and the node stays, greyed', greyed, greyed ? 'greyed' : 'not marked');

const after = await openMenu('Bore');
check(
  'the menu offers it back   ',
  entry(after, 'unsuppress') !== undefined && entry(after, 'suppress') === undefined,
  after.items.map((i) => i.action).join(','),
);
await choose('unsuppress');
const restored = await page.evaluate(() => window.__volume());
check(
  'and letting go cuts again ',
  Math.abs(restored - bored) < 1,
  `${restored.toFixed(0)} mm3`,
);

// ----------------------------------------- what a suppression turns off

// The block's extrude hands nothing on when held back, so the bore built on it
// has nothing to cut: it is off, and the graph says so and says why.
await openMenu('Body');
await choose('suppress');
await page.evaluate(() => window.__settle());
await page.waitForTimeout(400);
const off = await page.evaluate(() => {
  const view = (label) => document.querySelector(`.node[data-node-id="${window.__idOf(label)}"]`);
  const bore = view('Bore');
  const body = view('Body');
  return {
    heldBack: bore?.dataset.heldBack === 'true',
    status: bore?.querySelector('.node-status')?.textContent ?? '',
    why: bore?.querySelector('.node-status')?.title ?? '',
    count: body?.querySelector('.node-status')?.textContent ?? '',
    dashed: document.querySelectorAll('path.wire.wire-held').length,
  };
});
check(
  'what it turns off says so ',
  off.heldBack && off.status === 'off' && /Body is suppressed/.test(off.why),
  JSON.stringify(off),
);
check('and the cause counts it   ', off.count === 'turns off 1', off.count);
check('the wire to it is dashed  ', off.dashed === 1, `${off.dashed} dashed`);
if (process.env.SHOTS_DIR) {
  await page.locator('#node-editor').screenshot({ path: `${process.env.SHOTS_DIR}/suppression-graph.png` });
}

// Clicking "off" goes to the node that did it.
await page.evaluate(() => window.wirecad.editor.reveal(window.__idOf('Bore')));
await page.waitForTimeout(500);
await page.locator(`.node[data-node-id="${await page.evaluate(() => window.__idOf('Bore'))}"] .node-status`).click();
await page.waitForTimeout(300);
const went = await page.evaluate(() => document.querySelector('.node.node-selected')?.dataset.nodeId ?? null);
check(
  'clicking it selects the cause',
  went === (await page.evaluate(() => window.__idOf('Body'))),
  String(went),
);
await openMenu('Body');
await choose('unsuppress');
await page.evaluate(() => window.__settle());
const clear = await page.evaluate(() => document.querySelectorAll('.node[data-held-back], path.wire.wire-held').length);
check('letting go clears it all  ', clear === 0, `${clear} still marked`);

// ------------------------------------------------------ deleting from the middle

// A fillet on the end of the chain, so the bore has something reading it.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const bore = window.__idOf('Bore');
  graph.addNode('solid.fillet', { id: 'roundoff', label: 'Roundoff', inputs: { radius: 2 } });
  graph.connect({ node: bore, port: 'solid' }, { node: 'roundoff', port: 'solid' });
  await window.__settle();
});

const middle = await openMenu('Bore');
check(
  'delete says what takes over',
  entry(middle, 'delete')?.detail === '1 node reads Body instead',
  entry(middle, 'delete')?.detail ?? 'nothing said',
);
await choose('delete');

const healed = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const source = graph.incomingEdge('roundoff', 'solid');
  return {
    gone: window.__idOf('Bore') === null,
    reads: source === undefined ? null : (graph.getNode(source.from.node)?.label ?? null),
    errors: window.wirecad.reports().filter((r) => r.error !== undefined).length,
  };
});
check(
  'and the chain closes over ',
  healed.gone && healed.reads === 'Body' && healed.errors === 0,
  `${healed.gone ? 'gone' : 'still there'} · roundoff reads ${healed.reads} · ${healed.errors} errors`,
);

// --------------------------------------------------------- renaming and hiding

await openMenu('Roundoff');
await choose('rename');
await page.locator('.node-rename').fill('Broken edges');
await page.keyboard.press('Enter');
const renamed = await page.evaluate(() => window.__idOf('Broken edges') !== null);
check('rename takes on the node  ', renamed, renamed ? 'renamed' : 'not renamed');

await openMenu('Broken edges');
await choose('hide');
const hidden = await page.evaluate(async () => {
  // Selecting it is what the right-click did, and a selected node is drawn as a
  // ghost whatever its setting says. The question is what the model shows.
  window.wirecad.select(null);
  await window.__settle();
  const id = window.__idOf('Broken edges');
  return { drawn: window.wirecad.visible().includes(id), id };
});
check('hide takes it off screen  ', !hidden.drawn, hidden.drawn ? 'still drawn' : 'hidden');

const pinned = await openMenu('Broken edges');
check(
  'and the rule is offered back',
  entry(pinned, 'show') !== undefined && entry(pinned, 'auto') !== undefined,
  pinned.items.map((i) => i.action).join(','),
);
await choose('auto');
const automatic = await page.evaluate(async () => {
  await window.__settle();
  const id = window.__idOf('Broken edges');
  return window.wirecad.visible().includes(id);
});
check('letting the model decide  ', automatic, automatic ? 'drawn again' : 'still hidden');

// --------------------------------------------------------------- what reopens

await page.evaluate(() => {
  window.wirecad.graph.addNode('sketch.constrained', { id: 'drawing', label: 'Drawing' });
});
const sketch = await openMenu('Drawing');
check(
  'a sketch reopens for editing',
  entry(sketch, 'edit')?.disabled === false,
  entry(sketch, 'edit')?.disabled === false ? 'offered' : 'refused',
);
await page.keyboard.press('Escape');
const closed = await page.locator('.menu').count();
check('escape closes the menu    ', closed === 0, `${closed} menus open`);

// --------------------------------------------------- adding from the background

// The starter model again, so the volumes below are the box and its bore.
await page.evaluate(() => window.__reset());
await page.evaluate(() => window.wirecad.editor.frame());
await page.waitForTimeout(300);

// Somewhere in the graph with nothing on it, found by asking what a click there
// would land on rather than trusting the layout to leave a gap.
const empty = await page.evaluate(() => {
  const editor = document.getElementById('node-editor');
  const rect = editor.getBoundingClientRect();
  for (let y = rect.bottom - 30; y > rect.top + 30; y -= 20) {
    for (let x = rect.right - 30; x > rect.left + 30; x -= 20) {
      const hit = document.elementFromPoint(x, y);
      if (hit === null || !editor.contains(hit)) continue;
      if (hit.closest('.node, [data-group-id], .editor-hud') !== null) continue;
      if (hit.tagName === 'path') continue;
      return { x, y };
    }
  }
  return null;
});
if (empty === null) throw new Error('no empty background in the node editor to right-click');
await page.mouse.click(empty.x, empty.y, { button: 'right' });
await page.locator('.menu').waitFor({ state: 'visible' });
const adding = await page.evaluate(() => ({
  title: document.querySelector('.menu .menu-title')?.textContent ?? '',
  actions: [...document.querySelectorAll('.menu .menu-item')].map((i) => i.dataset.action),
}));
check(
  'the background offers nodes',
  adding.title === 'Add node' && adding.actions[0] === 'math.number',
  `${adding.title} · ${adding.actions.join(',')}`,
);
const numbersBefore = await page.evaluate(
  () => window.wirecad.graph.allNodes().filter((n) => n.type === 'math.number').length,
);
await choose('math.number');
await page.locator('.node-rename').waitFor({ state: 'visible' });
await page.keyboard.type('Wall');
await page.keyboard.press('Enter');
const added = await page.evaluate(() => {
  const numbers = window.wirecad.graph.allNodes().filter((n) => n.type === 'math.number');
  const wall = numbers.find((n) => n.label === 'Wall');
  const slider = [...document.querySelectorAll('#controls .control')].some((c) =>
    c.textContent.includes('Wall'),
  );
  return { count: numbers.length, pinned: wall?.pinned === true, slider };
});
check(
  'a named Number is a parameter',
  added.count === numbersBefore + 1 && added.pinned && added.slider,
  JSON.stringify(added),
);
await page.screenshot({ path: process.env.SHOT ?? '/tmp/verify-menu-add.png' });

// ------------------------------------------------------------------- avatars

const wallMenu = await openMenu('Wall');
check('a Number offers an avatar  ', entry(wallMenu, 'avatar') !== undefined, wallMenu.items.map((i) => i.action).join(','));
await choose('avatar');
const made = await page.evaluate(() => {
  const avatar = window.wirecad.graph.allNodes().find((n) => n.type === 'math.avatar');
  const view = document.querySelector(`.node[data-node-id="${avatar?.id}"]`);
  const link = document.querySelector('path.wire.wire-avatar');
  return {
    id: avatar?.id ?? null,
    title: view?.querySelector('.node-title')?.textContent ?? null,
    inputPort: view?.querySelector('.port-in') !== null,
    linkShown: link !== null && getComputedStyle(link).display !== 'none',
  };
});
check(
  'it is named for its parameter',
  made.title === 'Wall' && !made.inputPort,
  JSON.stringify(made),
);
check('selected, its link is shown', made.linkShown, String(made.linkShown));

// Wire it by hand into the extrude's distance, as a person would. Every
// point is checked to land on what it aims at before it is used.
const centre = async (selector) => {
  const box = await page.locator(selector).boundingBox();
  if (box === null) throw new Error(`nothing at ${selector}`);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const ok = await page.evaluate(
    ({ x, y, selector }) => document.elementFromPoint(x, y)?.closest(selector) !== null,
    { ...at, selector },
  );
  if (!ok) throw new Error(`${selector} is covered at ${at.x},${at.y}`);
  return at;
};
const bodyId = await page.evaluate(() => window.__idOf('Body'));
// Everything in view, then the avatar dragged by its header to just left of
// the extrude, where it is used: the point of an avatar.
await page.evaluate(() => window.wirecad.editor.frame());
await page.waitForTimeout(300);
const header = await centre(`.node[data-node-id="${made.id}"] .node-title`);
const target = await centre(`.port-in[data-node-id="${bodyId}"][data-port-id="distance"]`);
await page.mouse.move(header.x, header.y);
await page.mouse.down();
await page.mouse.move(target.x - 170, target.y + 60, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(450);
const fromPort = await centre(`.node[data-node-id="${made.id}"] .port-out`);
const toPort = await centre(`.port-in[data-node-id="${bodyId}"][data-port-id="distance"]`);
await page.mouse.move(fromPort.x, fromPort.y);
await page.mouse.down();
await page.mouse.move(toPort.x, toPort.y, { steps: 8 });
await page.mouse.up();
const linked = await page.evaluate((body) => {
  const edge = window.wirecad.graph.incomingEdge(body, 'distance');
  return edge === undefined ? null : edge.from.node;
}, bodyId);
check('a wire from it reaches the extrude', linked === made.id, `distance reads ${linked}`);
await page.evaluate(() => {
  const wall = window.wirecad.graph.allNodes().find((n) => n.label === 'Wall');
  window.wirecad.graph.setInput(wall.id, 'value', 25);
});
const driven = await page.evaluate(() => window.__volume());
const expected = 60 * 40 * 25 - Math.PI * 8 * 8 * 25;
check(
  'the avatar drives the extrude',
  Math.abs(driven - expected) / expected < 0.01,
  `${Math.round(driven)} mm3, expected ${Math.round(expected)}`,
);

await page.evaluate(() => window.wirecad.select(null));
const hiddenLink = await page.evaluate(() => {
  const link = document.querySelector('path.wire.wire-avatar');
  return link !== null && getComputedStyle(link).display === 'none';
});
check('unselected, its link is not drawn', hiddenLink, String(hiddenLink));
await page.screenshot({ path: process.env.SHOT_AVATAR ?? '/tmp/verify-menu-avatar.png' });

await openMenu('Wall');
await choose('delete');
const afterDelete = await page.evaluate((body) => ({
  avatars: window.wirecad.graph.allNodes().filter((n) => n.type === 'math.avatar').length,
  wired: window.wirecad.graph.incomingEdge(body, 'distance') !== undefined,
}), bodyId);
check(
  'deleting the parameter takes its avatars',
  afterDelete.avatars === 0 && !afterDelete.wired,
  JSON.stringify(afterDelete),
);

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
