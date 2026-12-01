/**
 * Checks that nodes can be gathered into a group and rolled up into one box:
 * picked with Shift, grouped with Ctrl+G, drawn as one box whose wires land on
 * its ports, opened out again, refused when a node sits between, undone, and
 * kept across a reload — and that none of it changes the model.
 *
 *   npm run dev
 *   npm run verify:groups
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.SHOTS_DIR ?? 'verify-shots';
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: Number(process.env.SHOT_SCALE ?? 1),
});
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));

async function boot() {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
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
    window.__idOf = (label) =>
      window.wirecad.graph.allNodes().find((n) => (n.label ?? n.type) === label)?.id ?? null;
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
  });
}

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

/** Waits for the layout's glide to finish, so a click lands where it aims. */
async function rest() {
  const where = () =>
    page.evaluate(() =>
      JSON.stringify([
        ...window.wirecad.graph.allNodes().map((n) => n.position),
        ...window.wirecad.graph.allGroups().map((g) => g.position),
      ]),
    );
  let last = await where();
  for (let i = 0; i < 50; i++) {
    await page.waitForTimeout(150);
    const now = await where();
    if (now === last) return;
    last = now;
  }
  throw new Error('the layout never came to rest');
}

/**
 * Clicks the middle of an element, after making sure that is what a click
 * there would actually hit: the toolbar and panels float over parts of the
 * page, and a click that silently lands on one of them proves nothing.
 */
async function clickOn(selector, options = {}) {
  const box = await page.locator(selector).boundingBox();
  if (box === null) throw new Error(`${selector} is not on screen`);
  const x = box.x + Math.min(box.width / 2, options.dx ?? box.width / 2);
  const y = box.y + box.height / 2;
  const hit = await page.evaluate(
    ([px, py, sel]) => {
      const el = document.elementFromPoint(px, py);
      return el !== null && el.closest(sel) !== null;
    },
    [x, y, selector],
  );
  if (!hit) throw new Error(`a click at ${selector} would land on something else`);
  if (options.shift) await page.keyboard.down('Shift');
  await page.mouse.click(x, y, { button: options.button ?? 'left' });
  if (options.shift) await page.keyboard.up('Shift');
}

const header = (id) => `.node[data-node-id="${id}"] .node-header .node-title`;

await boot();
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  await window.__settle();
});
await rest();
// Framed once the layout has finished moving things, not before.
const reframe = async () => {
  await rest();
  await page.evaluate(() => window.wirecad.editor.frame());
};
await reframe();

const ids = await page.evaluate(() => ({
  bodyProfile: window.__idOf('Body profile'),
  body: window.__idOf('Body'),
  boreProfile: window.__idOf('Bore profile'),
  bore: window.__idOf('Bore'),
}));
const volumeBefore = await page.evaluate(() => window.__volume());

// ----------------------------------------------------------- picking several

await clickOn(header(ids.boreProfile));
await clickOn(header(ids.bore), { shift: true });
const picked = await page.evaluate(() => document.querySelectorAll('.node-picked').length);
check('shift-click picks a second node   ', picked === 2, `${picked} picked`);

// ------------------------------------------------------------------ grouping

await page.keyboard.press('Control+g');
await rest();
const grouped = await page.evaluate(() => {
  const groups = window.wirecad.graph.allGroups();
  return {
    groups: groups.map((g) => ({ members: g.members, collapsed: g.collapsed === true })),
    boxes: document.querySelectorAll('.node-rollup').length,
    nodes: document.querySelectorAll('.node[data-node-id]').length,
    title: document.querySelector('.node-rollup .node-title')?.textContent ?? null,
    ins: [...document.querySelectorAll('.node-rollup .port-in')].map((p) => `${p.dataset.nodeId}.${p.dataset.portId}`),
    outs: [...document.querySelectorAll('.node-rollup .port-out')].map(
      (p) => `${p.dataset.nodeId}.${p.dataset.portId}`,
    ),
  };
});
check(
  'Ctrl+G rolls the two up into a box',
  grouped.groups.length === 1 && grouped.groups[0].collapsed && grouped.boxes === 1 && grouped.nodes === 2,
  JSON.stringify(grouped),
);
check('the box is named after its end   ', grouped.title === 'Bore group', String(grouped.title));
check(
  'its ports are the wires across it',
  grouped.ins.join() === `${ids.bore}.target` && grouped.outs.join() === `${ids.bore}.solid`,
  `in ${grouped.ins.join()} · out ${grouped.outs.join()}`,
);

// Every wire drawn ends on a port dot that is on screen: the Body → Bore wire
// now meets the box rather than a node that is no longer drawn.
const loose = await page.evaluate(() => {
  const dots = [...document.querySelectorAll('.port')].map((dot) => {
    const r = dot.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const near = (p) => dots.some((d) => Math.hypot(d.x - p.x, d.y - p.y) < 4);
  const ends = [];
  for (const path of document.querySelectorAll('path.wire:not(.wire-ghost)')) {
    const m = path.getScreenCTM();
    const length = path.getTotalLength();
    for (const at of [0, length]) {
      const p = path.getPointAtLength(at);
      const s = new DOMPoint(p.x, p.y).matrixTransform(m);
      if (!near(s)) ends.push(`${Math.round(s.x)},${Math.round(s.y)}`);
    }
  }
  return { wires: document.querySelectorAll('path.wire').length, loose: ends };
});
check('every wire ends on a port        ', loose.loose.length === 0, `${loose.wires} wires, loose: ${loose.loose.join(' ')}`);

const volumeGrouped = await page.evaluate(() => window.__volume());
check(
  'rolling up does not touch the model',
  Math.abs(volumeGrouped - volumeBefore) < 1e-6,
  `${volumeBefore.toFixed(1)} → ${volumeGrouped.toFixed(1)} mm³`,
);
await page.screenshot({ path: `${shots}/groups-rolled-up.png` });

// ------------------------------------------------- selecting a body inside it

await page.evaluate((id) => window.wirecad.select(id), ids.bore);
const lit = await page.evaluate(() => document.querySelector('.node-rollup')?.classList.contains('node-selected'));
check('a body chosen in the view lights its box', lit === true, String(lit));

// ------------------------------------------------------------------ expanding

await reframe();
await clickOn('.node-rollup .group-toggle');
await rest();
const opened = await page.evaluate(() => ({
  boxes: document.querySelectorAll('.node-rollup').length,
  halos: document.querySelectorAll('.group-halo').length,
  tabs: document.querySelectorAll('.group-tab').length,
  nodes: document.querySelectorAll('.node[data-node-id]').length,
}));
check(
  'the chevron opens it out, marked',
  opened.boxes === 0 && opened.halos === 1 && opened.tabs === 1 && opened.nodes === 4,
  JSON.stringify(opened),
);
// The tint covers each member and no other node: a rectangle round the two
// would also have taken in the corner of Body, which is not in the group.
const halo = await page.evaluate((members) => {
  const rects = [...document.querySelectorAll('.group-halo rect')].map((r) => r.getBoundingClientRect());
  const inside = (r, h) => r.left >= h.left && r.right <= h.right && r.top >= h.top && r.bottom <= h.bottom;
  const meets = (r, h) => r.left < h.right && r.right > h.left && r.top < h.bottom && r.bottom > h.top;
  const covered = members.every((id) => {
    const r = document.querySelector(`.node[data-node-id="${id}"]`).getBoundingClientRect();
    return rects.some((h) => inside(r, h));
  });
  const intruders = [...document.querySelectorAll('.node[data-node-id]')]
    .filter((el) => !members.includes(el.dataset.nodeId))
    .filter((el) => rects.some((h) => meets(el.getBoundingClientRect(), h)))
    .map((el) => el.dataset.nodeId);
  return { covered, intruders };
}, [ids.boreProfile, ids.bore]);
check(
  'the tint covers its nodes and no other',
  halo.covered && halo.intruders.length === 0,
  JSON.stringify(halo),
);
await reframe();
await page.screenshot({ path: `${shots}/groups-expanded.png` });

// --------------------------------------------------------------------- undo

await page.locator('#node-editor').focus();
await page.keyboard.press('Control+z');
await rest();
const undone = await page.evaluate(() => ({
  boxes: document.querySelectorAll('.node-rollup').length,
  collapsed: window.wirecad.graph.allGroups()[0]?.collapsed === true,
}));
check('undo rolls it back up            ', undone.boxes === 1 && undone.collapsed, JSON.stringify(undone));
await page.keyboard.press('Control+z');
await rest();
const ungrouped = await page.evaluate(() => window.wirecad.graph.allGroups().length);
check('undo again takes the group away  ', ungrouped === 0, `${ungrouped} groups`);
await page.keyboard.press('Control+Shift+z');
await rest();

// ------------------------------------------------------------------ refusal

await reframe();
await clickOn('.node-rollup .group-toggle');
await reframe();
await clickOn(header(ids.bodyProfile));
await clickOn(header(ids.bore), { shift: true });
await page.keyboard.press('Control+g');
const refusal = await page.evaluate(() => ({
  hud: document.querySelector('.editor-hud')?.textContent ?? '',
  groups: window.wirecad.graph.allGroups().length,
}));
check(
  'a node in between is named, not grouped over',
  /Body is wired between them/.test(refusal.hud) && refusal.groups === 1,
  JSON.stringify(refusal),
);

// ------------------------------------------------------------ marquee picking

const editorBox = await page.locator('#node-editor').boundingBox();
await page.keyboard.down('Shift');
await page.mouse.move(editorBox.x + 4, editorBox.y + 4);
await page.mouse.down();
await page.mouse.move(editorBox.x + editorBox.width - 4, editorBox.y + editorBox.height - 4, { steps: 6 });
await page.mouse.up();
await page.keyboard.up('Shift');
const swept = await page.evaluate(() => document.querySelectorAll('.node-picked').length);
check('shift-dragging the canvas picks what it covers', swept === 4, `${swept} picked`);

// ---------------------------------------------------------- the menu and Ctrl+Shift+G

await page.evaluate(() => window.wirecad.editor.select(null));
await reframe();
await clickOn(`.node[data-node-id="${ids.bore}"] .node-header .node-title`, { button: 'right' });
await page.locator('.menu').waitFor({ state: 'visible' });
const menu = await page.evaluate(() =>
  [...document.querySelectorAll('.menu-item')].map((item) => ({
    action: item.dataset.action,
    detail: item.querySelector('.menu-detail')?.textContent ?? null,
    disabled: item.disabled,
  })),
);
const rollUp = menu.find((item) => item.action === 'roll-up');
check('the node menu offers its group   ', rollUp !== undefined && !rollUp.disabled, JSON.stringify(rollUp));
await page.locator('.menu-item[data-action="roll-up"]').click();
await rest();
const viaMenu = await page.evaluate(() => document.querySelectorAll('.node-rollup').length);
check('and rolls it up from there       ', viaMenu === 1, `${viaMenu} boxes`);

// ------------------------------------------------------------------- reload

// The autosave waits for the graph to stop moving; wait for it to be written
// rather than guessing how long the glide takes.
await page.waitForFunction(
  () => {
    const text = window.localStorage.getItem('wirecad.autosave.v1');
    return text !== null && JSON.parse(text).graph.groups?.[0]?.collapsed === true;
  },
  null,
  { timeout: 15_000 },
);
await boot();
await rest();
const reloaded = await page.evaluate(() => ({
  groups: window.wirecad.graph.allGroups().map((g) => g.collapsed === true),
  boxes: document.querySelectorAll('.node-rollup').length,
}));
check(
  'a reload keeps the group rolled up',
  reloaded.groups.join() === 'true' && reloaded.boxes === 1,
  JSON.stringify(reloaded),
);

await reframe();
await clickOn('.node-rollup .node-title');
await page.keyboard.press('Control+Shift+g');
await rest();
const released = await page.evaluate(() => ({
  groups: window.wirecad.graph.allGroups().length,
  nodes: document.querySelectorAll('.node[data-node-id]').length,
}));
check('Ctrl+Shift+G lets the nodes go   ', released.groups === 0 && released.nodes === 4, JSON.stringify(released));

check('no page errors                   ', pageErrors.length === 0, pageErrors.join(' | ') || 'none');

await browser.close();
console.log(failures === 0 ? '\nall group checks passed' : `\n${failures} group check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
