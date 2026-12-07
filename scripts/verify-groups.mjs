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
  if (!hit) {
    const there = await page.evaluate(([px, py]) => {
      const el = document.elementFromPoint(px, py);
      return el === null ? 'nothing (off screen)' : `${el.tagName}.${el.className}`;
    }, [x, y]);
    throw new Error(`a click at ${selector} would land on ${there}, at ${Math.round(x)},${Math.round(y)}`);
  }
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
  frames: document.querySelectorAll('.group-frame').length,
  nodes: document.querySelectorAll('.node[data-node-id]').length,
}));
check(
  'the chevron opens it out, framed',
  opened.boxes === 0 && opened.frames === 1 && opened.nodes === 4,
  JSON.stringify(opened),
);
/** The frame's rectangle, what is in it, and what is in it that should not be. */
const frameCheck = (members, others = []) =>
  page.evaluate(
    ([inGroup, boxes]) => {
      const frame = document.querySelector('.group-frame').getBoundingClientRect();
      const inside = (r) =>
        r.left >= frame.left && r.right <= frame.right && r.top >= frame.top && r.bottom <= frame.bottom;
      const meets = (r) =>
        r.left < frame.right && r.right > frame.left && r.top < frame.bottom && r.bottom > frame.top;
      const members = [
        ...inGroup.map((id) => document.querySelector(`.node[data-node-id="${id}"]`)),
        ...boxes.map((id) => document.querySelector(`.node-rollup[data-group-id="${id}"]`)),
      ];
      const intruders = [...document.querySelectorAll('.node[data-node-id], .node-rollup')]
        .filter((el) => !members.includes(el))
        .filter((el) => meets(el.getBoundingClientRect()))
        .map((el) => el.dataset.nodeId ?? el.dataset.groupId);
      const title = document.querySelector('.group-frame .group-title');
      const titleBox = title.getBoundingClientRect();
      const nodeTitle = document.querySelector('.node .node-title');
      return {
        contained: members.every((el) => el !== null && inside(el.getBoundingClientRect())),
        intruders,
        titleAt: [Math.round(titleBox.left - frame.left), Math.round(titleBox.top - frame.top)],
        titleSize: parseFloat(getComputedStyle(title).fontSize),
        nodeTitleSize: parseFloat(getComputedStyle(nodeTitle).fontSize),
      };
    },
    [members, others],
  );
const framed = await frameCheck([ids.boreProfile, ids.bore]);
check(
  'the frame holds its nodes and no other',
  framed.contained && framed.intruders.length === 0,
  JSON.stringify(framed),
);
check(
  'its name is top left, larger than a node\'s',
  framed.titleAt[0] < 60 && framed.titleAt[1] < 30 && framed.titleSize > framed.nodeTitleSize,
  `at ${framed.titleAt} · ${framed.titleSize}px against ${framed.nodeTitleSize}px`,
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
const hud = () =>
  page.evaluate(() => ({
    hud: document.querySelector('.editor-hud')?.textContent ?? '',
    groups: window.wirecad.graph.allGroups().length,
  }));
// One node from inside the group and one from outside: two levels at once.
await clickOn(header(ids.bodyProfile));
await clickOn(header(ids.bore), { shift: true });
await page.keyboard.press('Control+g');
const levels = await hud();
check(
  'a node in a group and one outside it are refused',
  /in Bore group and some are not/.test(levels.hud) && levels.groups === 1,
  JSON.stringify(levels),
);
// The whole group and Body profile, skipping Body, which sits between them.
await clickOn(header(ids.bodyProfile));
await clickOn(header(ids.boreProfile), { shift: true });
await clickOn(header(ids.bore), { shift: true });
await page.keyboard.press('Control+g');
const refusal = await hud();
check(
  'a node in between is named, not grouped over',
  /Body is wired between them/.test(refusal.hud) && refusal.groups === 1,
  JSON.stringify(refusal),
);
// The refusal before this one went up a moment ago, and its time runs out
// first; it must not take this one down with it. The clicks between them
// take more than a second, so a second from now its time has run out.
await page.waitForTimeout(1000);
const lasting = await hud();
check(
  'and the refusal stays up its while',
  /Body is wired between them/.test(lasting.hud),
  JSON.stringify(lasting),
);

// ---------------------------------------------- left selects, middle pans

const transform = () => page.evaluate(() => document.querySelector('.editor-canvas').style.transform);
const editorBox = await page.locator('#node-editor').boundingBox();
const beforeSweep = await transform();
await page.mouse.move(editorBox.x + 4, editorBox.y + 4);
await page.mouse.down();
await page.mouse.move(editorBox.x + editorBox.width - 4, editorBox.y + editorBox.height - 4, { steps: 6 });
await page.mouse.up();
const swept = await page.evaluate(() => document.querySelectorAll('.node-picked').length);
check(
  'dragging the canvas picks what it covers, and does not pan',
  swept === 4 && (await transform()) === beforeSweep,
  `${swept} picked`,
);

const beforePan = await transform();
await page.mouse.move(editorBox.x + 40, editorBox.y + editorBox.height - 30);
await page.mouse.down({ button: 'middle' });
await page.mouse.move(editorBox.x + 140, editorBox.y + editorBox.height - 70, { steps: 6 });
await page.mouse.up({ button: 'middle' });
const afterPan = await transform();
const stillPicked = await page.evaluate(() => document.querySelectorAll('.node-picked').length);
check(
  'the middle button pans, and leaves the selection alone',
  afterPan !== beforePan && stillPicked === 4,
  `${beforePan} → ${afterPan}, ${stillPicked} picked`,
);

await clickOn('#node-editor', { dx: 6 });
const cleared = await page.evaluate(() => document.querySelectorAll('.node-picked, .node-selected').length);
check('a click on the canvas lets go of the selection', cleared === 0, `${cleared} still lit`);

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

// ------------------------------------------------------------------ nesting

// The rolled-up bore and the two nodes of the block gather into one group,
// with the bore's box inside it whole.
await reframe();
await clickOn(header(ids.bodyProfile));
await clickOn(header(ids.body), { shift: true });
await clickOn('.node-rollup .node-title', { shift: true });
await page.keyboard.press('Control+g');
await rest();
const nested = await page.evaluate(() => {
  const groups = window.wirecad.graph.allGroups();
  const outer = groups.find((g) => g.parent === undefined);
  const inner = groups.find((g) => g.parent !== undefined);
  return {
    count: groups.length,
    outer: outer?.id ?? null,
    inner: inner?.id ?? null,
    innerParent: inner?.parent ?? null,
    outerMembers: outer?.members ?? [],
    boxes: [...document.querySelectorAll('.node-rollup')].map((el) => el.dataset.groupId),
  };
});
check(
  'a box and two nodes gather into one group',
  nested.count === 2 && nested.innerParent === nested.outer && nested.outerMembers.length === 2 &&
    nested.boxes.join() === nested.outer,
  JSON.stringify(nested),
);

await reframe();
await clickOn(`.node-rollup[data-group-id="${nested.outer}"] .group-toggle`);
await rest();
await reframe();
const openedOuter = await frameCheck([ids.bodyProfile, ids.body], [nested.inner]);
check(
  'opened, its frame holds the box inside it',
  openedOuter.contained && openedOuter.intruders.length === 0,
  JSON.stringify(openedOuter),
);
await page.screenshot({ path: `${shots}/groups-nested.png` });

await clickOn(`.node-rollup[data-group-id="${nested.inner}"] .group-toggle`);
await rest();
await reframe();
const twoFrames = await page.evaluate(([outer, inner]) => {
  const rect = (id) => document.querySelector(`[data-group-frame="${id}"]`).getBoundingClientRect();
  const o = rect(outer);
  const i = rect(inner);
  return {
    frames: document.querySelectorAll('.group-frame').length,
    within: i.left >= o.left && i.right <= o.right && i.top >= o.top && i.bottom <= o.bottom,
  };
}, [nested.outer, nested.inner]);
check('a frame opens inside a frame      ', twoFrames.frames === 2 && twoFrames.within, JSON.stringify(twoFrames));
await page.screenshot({ path: `${shots}/groups-nested-open.png` });

// ------------------------------------------------------------------- reload

// The autosave waits for the graph to stop moving; wait for it to be written
// rather than guessing how long the glide takes.
await page.waitForFunction(
  () => {
    const text = window.localStorage.getItem('wirecad.autosave.v1');
    return text !== null && (JSON.parse(text).graph.groups ?? []).some((g) => g.parent !== undefined);
  },
  null,
  { timeout: 15_000 },
);
await boot();
await rest();
const reloaded = await page.evaluate(() => ({
  parents: window.wirecad.graph.allGroups().map((g) => g.parent ?? null),
  frames: document.querySelectorAll('.group-frame').length,
}));
check(
  'a reload keeps the nesting',
  reloaded.parents.filter((p) => p !== null).length === 1 && reloaded.frames === 2,
  JSON.stringify(reloaded),
);

// Letting go of the outer group leaves the inner one standing on its own.
await reframe();
await clickOn(`[data-group-frame="${nested.outer}"] .group-title`);
await page.keyboard.press('Control+Shift+g');
await rest();
const released = await page.evaluate(() => ({
  groups: window.wirecad.graph.allGroups().map((g) => ({ id: g.id, parent: g.parent ?? null })),
  nodes: document.querySelectorAll('.node[data-node-id]').length,
}));
check(
  'Ctrl+Shift+G lets go of the outer group only',
  released.groups.length === 1 && released.groups[0].id === nested.inner && released.groups[0].parent === null &&
    released.nodes === 4,
  JSON.stringify(released),
);

// ------------------------------------------- one node out of its group

// A chain a → b → c → d of the starter's kind: sketch, extrude, bore, and a
// fillet after it, with the last three grouped. The first of them can leave;
// the middle one cannot, and says why.
const leaving = await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  await window.__settle();
  const ids = graph.allNodes().map((n) => ({ id: n.id, label: n.label ?? n.type }));
  const body = ids.find((n) => n.label === 'Body').id;
  const bore = ids.find((n) => n.label === 'Bore').id;
  graph.addNode('solid.fillet', { id: 'round', label: 'Round', inputs: { radius: 1 } });
  graph.connect({ node: bore, port: 'solid' }, { node: 'round', port: 'solid' });
  const group = graph.addGroup([body, bore, 'round'], { label: 'Housing' });
  await window.__settle();
  return { body, bore, group: group.id };
});
const menuOn = async (nodeId) => {
  // The layout glides nodes into place after a change; wait for it to rest,
  // then click through the suite's own helper, which checks where it lands.
  await page.waitForTimeout(1500);
  // Laid out anew, a node can sit outside the part of the graph on screen.
  await page.evaluate((id) => window.wirecad.editor.reveal(id), nodeId);
  await page.waitForTimeout(600);
  await clickOn(header(nodeId), { button: 'right' });
  await page.waitForTimeout(250);
  return page.evaluate(() => {
    const entry = document.querySelector('.menu-item[data-action="leave-group"]');
    return entry === null ? null : { disabled: entry.disabled, title: entry.title };
  });
};
const middle = await menuOn(leaving.bore);
check(
  'a node in the middle of a group cannot leave it, and says why',
  middle !== null && middle.disabled && /between other nodes/.test(middle.title),
  JSON.stringify(middle),
);
await page.keyboard.press('Escape');
const first = await menuOn(leaving.body);
check('the node at the start can', first !== null && !first.disabled, JSON.stringify(first));
await page.locator('.menu-item[data-action="leave-group"]').click();
await page.waitForTimeout(300);
const after = await page.evaluate((ids) => {
  const { graph } = window.wirecad;
  return {
    left: graph.groupOf(ids.body)?.id ?? null,
    rest: graph.getGroup(ids.group) === undefined ? null : graph.nodesIn(ids.group).length,
  };
}, leaving);
check(
  'and once out, the rest stay grouped',
  after.left === null && after.rest === 2,
  JSON.stringify(after),
);

check('no page errors                   ', pageErrors.length === 0, pageErrors.join(' | ') || 'none');

await browser.close();
console.log(failures === 0 ? '\nall group checks passed' : `\n${failures} group check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
