/**
 * Checks drawing a constrained sketch in a sketch session, and that what is
 * drawn becomes geometry. The solver's own geometry is checked without a
 * browser, in src/nodes/constrained.kernel.test.ts.
 *
 *   npm run dev
 *   npm run verify:constraints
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
  window.__volume = (mesh) => {
    const p = mesh.positions;
    const ix = mesh.indices;
    let total = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i] * 3;
      const b = ix[i + 1] * 3;
      const c = ix[i + 2] * 3;
      total +=
        p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return Math.abs(total) / 6;
  };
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
});

/** Refuses a click that would land on anything but the drawing. */
async function onCanvas(at, what) {
  const under = await page.evaluate(
    ([x, y]) => {
      const found = document.elementFromPoint(x, y);
      return found === null ? 'nothing' : `${found.tagName}.${found.className}`;
    },
    [at.x, at.y],
  );
  if (!under.startsWith('CANVAS')) throw new Error(`${what} is under ${under}, not the drawing`);
}

let failures = 0;

// Solving a constrained sketch to the size its numbers say, following a
// changed or wired dimension, and refusing what cannot hold are checked on the
// real kernel in src/nodes/constrained.kernel.test.ts. What is left here is the
// way a person gets there: draw in a sketch session, with more than one thing
// in it, and leave when done rather than the session deciding for you.
console.log('');
console.log('drawing one:');

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  // A sketch session needs the plane's value, which only a solve produces.
  await window.__settle();
});
// Where the camera is before a sketch takes it, to check it is handed back.
const cameraAt = () =>
  page.evaluate(() => {
    const { position } = window.wirecad.viewport.camera;
    return [position.x, position.y, position.z].map((n) => Math.round(n * 100) / 100);
  });
const cameraBefore = await cameraAt();

await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.locator('.feature-dialog select').first().selectOption({ label: 'XY Plane' });
await page.getByRole('button', { name: 'Create', exact: true }).click();

const panel = page.locator('.sketch-panel');
await panel.waitFor({ state: 'visible', timeout: 10_000 });

const canvas = await page.locator('canvas').first().boundingBox();
const at = (fx, fy) => [canvas.x + canvas.width * fx, canvas.y + canvas.height * fy];

// A rectangle...
await page.locator('.toolbar').getByRole('button', { name: 'Rectangle', exact: true }).click();
await page.mouse.click(...at(0.36, 0.34));
await page.mouse.click(...at(0.64, 0.62));
const afterRectangle = await panel.isVisible();

// ...and a circle inside it, in the same session.
await page.locator('.toolbar').getByRole('button', { name: 'Circle', exact: true }).click();
await page.mouse.click(...at(0.5, 0.48));
await page.mouse.click(...at(0.54, 0.48));

const drawn = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'sketch.constrained');
  if (node === undefined) return { found: false };

  const points = graph.inputValue(node.id, 'points') ?? [];
  const entities = graph.inputValue(node.id, 'entities') ?? [];
  const uv = [];
  for (let i = 0; i < points.length; i += 2) uv.push({ u: points[i], v: points[i + 1] });
  const circle = entities.find((row) => row[0] === 'circle');

  return {
    found: true,
    id: node.id,
    status: document.querySelector('.sketch-status')?.textContent ?? '',
    labels: graph.schemaOf(node.id).inputs.filter((p) => p.hidden !== true).map((p) => p.label),
    error: window.wirecad.reports().find((r) => r.nodeId === node.id)?.error ?? null,
    relations: (graph.inputValue(node.id, 'constraints') ?? []).map((row) => row[0]),
    kinds: entities.map((row) => row[0]),
    // The rectangle is the four points its edges run through.
    width: Math.max(...uv.slice(0, 4).map((p) => p.u)) - Math.min(...uv.slice(0, 4).map((p) => p.u)),
    height: Math.max(...uv.slice(0, 4).map((p) => p.v)) - Math.min(...uv.slice(0, 4).map((p) => p.v)),
    radius: circle === undefined ? 0 : circle[2],
  };
});

// Finish is the only thing that ends a session.
await panel.getByRole('button', { name: 'Finish', exact: true }).click();
await panel.waitFor({ state: 'hidden', timeout: 10_000 });
const cameraAfter = await cameraAt();

const extruded = await page.evaluate(async (sketchId) => {
  const { graph } = window.wirecad;
  graph.addNode('solid.extrude', { id: 'drawnBody', inputs: { distance: 10 } });
  graph.connect({ node: sketchId, port: 'profile' }, { node: 'drawnBody', port: 'profile' });
  await window.__settle();

  const mesh = window.wirecad.meshes().find((m) => m.nodeId === 'drawnBody');
  return {
    error: window.wirecad.reports().find((r) => r.nodeId === 'drawnBody')?.error ?? null,
    volume: mesh === undefined ? null : window.__volume(mesh),
  };
}, drawn.id);

const wantVolume = (drawn.width * drawn.height - Math.PI * drawn.radius ** 2) * 10;
const drawChecks = [
  ['drawing makes a Sketch node', drawn.found, String(drawn.found)],
  ['it stays open after a shape', afterRectangle, afterRectangle ? 'still drawing' : 'it left'],
  ['a rectangle and a circle    ', drawn.kinds.join(',') === 'line,line,line,line,circle',
    drawn.kinds.join(',')],
  ['it solves                   ', drawn.error === null, drawn.error ?? 'clean'],
  ['with the relations drawn    ', (drawn.relations ?? []).filter((k) => k === 'horizontal').length === 2 &&
    (drawn.relations ?? []).filter((k) => k === 'vertical').length === 2,
    (drawn.relations ?? []).join(',')],
  ['and no lengths assumed      ', (drawn.labels ?? []).join(',') === 'Plane,Measures from,originU,originV',
    (drawn.labels ?? []).join(',')],
  ['it says how loose it is     ', /degrees of freedom/.test(drawn.status), drawn.status],
  ['the view comes back         ', cameraAfter.join(',') === cameraBefore.join(','),
    `${cameraBefore.join(', ')} → ${cameraAfter.join(', ')}`],
  ['the circle becomes a hole   ', extruded.volume !== null && drawn.radius > 0 &&
    Math.abs(extruded.volume - wantVolume) / wantVolume < 0.01,
    extruded.error ?? `${extruded.volume?.toFixed(0)} mm3, wanted ${wantVolume.toFixed(0)}`],
];
for (const [name, ok, extra] of drawChecks) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${extra}`);
}

// A sketch nobody drew in should not be left behind.
const abandoned = await (async () => {
  await page.evaluate(async () => {
    const { graph } = window.wirecad;
    graph.restore({ version: 1, nodes: [], edges: [] });
    graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
    await window.__settle();
  });
  await page.getByRole('button', { name: 'Solid', exact: true }).click();
  await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
  await page.locator('.feature-dialog select').first().selectOption({ label: 'XY Plane' });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.locator('.sketch-panel').waitFor({ state: 'visible', timeout: 10_000 });
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await page.locator('.sketch-panel').waitFor({ state: 'hidden', timeout: 10_000 });
  return page.evaluate(() =>
    window.wirecad.graph.allNodes().filter((n) => n.type === 'sketch.constrained').length,
  );
})();

if (abandoned === 0) console.log('PASS  an empty one is not kept  → nothing left behind');
else {
  failures += 1;
  console.log(`FAIL  an empty one is not kept  → ${abandoned} left behind`);
}

// The interactive editor: select geometry in the view, apply relations, and
// place a dimension.
console.log('');
console.log('editing one:');

const edit = await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });

  // A wedge: a flat base and two loose corners, so there is freedom to remove.
  graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points: [0, 0, 40, 0, 25, 20],
      entities: [
        ['line', 0, 1],
        ['line', 1, 2],
        ['line', 2, 0],
      ],
      constraints: [
        ['lockU', 0, 'originU'],
        ['lockV', 0, 'originV'],
        ['horizontal', 0],
      ],
      dims: ['originU', 0, 'originV', 0],
    },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'sk', port: 'plane' });
  await window.__settle();
  return true;
});

await page.evaluate(() => window.wirecad.select('sk'));
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Edit Sketch', exact: true }).click();

const editor = page.locator('.sketch-panel');
await editor.waitFor({ state: 'visible', timeout: 10_000 });
const startStatus = await editor.locator('.sketch-status').innerText();

// Click the two sloping edges, then make them equal.
// Click the midpoint of an edge, read from wherever the solver has it now.
const pickEdge = async (a, b) => {
  const info = await page.evaluate(
    ([a, b]) => {
      const points = window.wirecad.sketch.solvedPoints();
      const from = points[a];
      const to = points[b];
      const uv = { u: (from.u + to.u) / 2, v: (from.v + to.v) / 2 };
      return { at: window.wirecad.screenOfSketch(uv.u, uv.v) };
    },
    [a, b],
  );
  await page.mouse.click(info.at.x, info.at.y);
};

await pickEdge(1, 2);
await pickEdge(2, 0);
await page.locator('.toolbar').getByRole('button', { name: 'Equal', exact: true }).click();
const afterEqual = await editor.locator('.sketch-status').innerText();

// A dimension is picked out, then put somewhere: where it lands is part of
// what it means.
const placeOut = async (a, b, outU, outV) => {
  const at = await page.evaluate(
    ([a, b, outU, outV]) => {
      const points = window.wirecad.sketch.solvedPoints();
      const mid = {
        u: (points[a].u + points[b].u) / 2,
        v: (points[a].v + points[b].v) / 2,
      };
      return window.wirecad.screenOfSketch(mid.u + outU, mid.v + outV);
    },
    [a, b, outU, outV],
  );
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(300);
};

await pickEdge(0, 1);
await page.locator('.toolbar').getByRole('button', { name: 'Dimension', exact: true }).click();
await placeOut(0, 1, 0, -18);
const afterDimension = await editor.locator('.sketch-status').innerText();

// One slope length is all that is left between this and a determined sketch.
await pickEdge(1, 2);
// Out square to the slope, which is what asks for its length rather than for
// one of the two components it covers.
await placeOut(1, 2, -24, -18);
const afterSecond = await editor.locator('.sketch-status').innerText();

const state = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const kinds = (graph.inputValue('sk', 'constraints') ?? []).map((row) => row[0]);
  const labels = graph
    .schemaOf('sk')
    .inputs.filter((p) => p.hidden !== true)
    .map((p) => p.label);
  return { kinds, labels, rows: document.querySelectorAll('.sketch-row').length };
});

await editor.getByRole('button', { name: 'Finish', exact: true }).click();

// Six unknowns, less a locked point and a horizontal base, is three.
const editChecks = [
  ['opens under-constrained    ', /3 degrees of freedom/.test(startStatus), startStatus],
  ['Equal takes one away       ', /2 degrees of freedom/.test(afterEqual), afterEqual],
  ['a dimension takes another  ', /1 degree of freedom/.test(afterDimension), afterDimension],
  ['the last one determines it ', /Fully constrained/.test(afterSecond), afterSecond],
  ['the relation is stored     ', state.kinds.includes('equal'), state.kinds.join(',')],
  ['dimensions become ports    ', state.labels.filter((l) => /^length/.test(l)).length === 2,
    state.labels.join(',')],
  ['every rule is listed       ', state.rows === state.kinds.length, `${state.rows} rows, ${state.kinds.length} rules`],
];
for (const [name, ok, extra] of editChecks) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${extra}`);
}

// Dimensioning the way a person does it: point at the thing, settle it, type
// the number over the drawing.
console.log('');
console.log('dimensioning one:');

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points: [0, 0, 40, 0, 25, 20, 60, 30],
      entities: [['line', 0, 1], ['line', 1, 2], ['line', 2, 0], ['circle', 3, 6]],
      constraints: [['lockU', 0, 'originU'], ['lockV', 0, 'originV'], ['horizontal', 0]],
      dims: ['originU', 0, 'originV', 0],
    },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'sk', port: 'plane' });
  await window.__settle();
  window.wirecad.select('sk');
});

await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Edit Sketch', exact: true }).click();
const drawing = page.locator('.sketch-panel');
await drawing.waitFor({ state: 'visible', timeout: 10_000 });

const view = await page.locator('canvas').first().boundingBox();
const nothing = { x: view.x + view.width - 90, y: view.y + view.height - 60 };
const sketchAt = (u, v) => page.evaluate(([u, v]) => window.wirecad.screenOfSketch(u, v), [u, v]);
const midOf = async (a, b) => {
  const points = await page.evaluate(() => window.wirecad.sketch.solvedPoints());
  return sketchAt((points[a].u + points[b].u) / 2, (points[a].v + points[b].v) / 2);
};

const freedomOf = async () =>
  Number(
    /(\d+) degree/.exec((await drawing.locator('.sketch-status').innerText()) ?? '')?.[1] ?? '-1',
  );
const looseBefore = await freedomOf();

await page.locator('.toolbar').getByRole('button', { name: 'Dimension', exact: true }).click();
const base = await midOf(0, 1);
await page.mouse.click(base.x, base.y);
const waiting = await page.locator('.sketch-label-field').count();

// Empty space settles a length that a second line would have made an angle.
await page.mouse.click(nothing.x, nothing.y);
await page.waitForTimeout(500);
const placed = await page.evaluate(() => ({
  labels: [...document.querySelectorAll('.sketch-label-field')].map((f) => f.value),
  focused: document.activeElement?.className ?? '',
  status: document.querySelector('.sketch-status')?.textContent ?? '',
}));

const looseAfter = await freedomOf();

// The number is typed over the drawing, and the sketch follows it.
await page.keyboard.type('55');
await page.keyboard.press('Enter');
await page.waitForTimeout(600);
const typed = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const dims = graph.inputValue('sk', 'dims') ?? [];
  return {
    dims,
    labels: [...document.querySelectorAll('.sketch-label-field')].map((f) => f.value),
    ports: graph.schemaOf('sk').inputs.filter((p) => p.hidden !== true).map((p) => p.label),
    error: window.wirecad.reports().find((r) => r.nodeId === 'sk')?.error ?? null,
  };
});

// A circle can only mean its radius, but it still gets laid out before it is
// left behind.
const circle = await page.evaluate(() => {
  const points = window.wirecad.sketch.solvedPoints();
  return window.wirecad.screenOfSketch(points[3].u + 6, points[3].v);
});
await onCanvas(circle, 'the circle being dimensioned');
await page.mouse.click(circle.x, circle.y);
const leader = await page.evaluate(() => {
  const points = window.wirecad.sketch.solvedPoints();
  return window.wirecad.screenOfSketch(points[3].u + 18, points[3].v - 18);
});
await onCanvas(leader, 'where the radius is laid out');
await page.mouse.move(leader.x, leader.y);
await page.mouse.click(leader.x, leader.y);
await page.waitForTimeout(500);
const radius = await page.evaluate(() => ({
  labels: [...document.querySelectorAll('.sketch-label-field')].map((f) => f.value),
  focused: document.activeElement?.className ?? '',
}));

await drawing.getByRole('button', { name: 'Finish', exact: true }).click();

const dimensionChecks = [
  ['one line waits to be put  ', waiting === 0, `${waiting} labels`],
  ['the placing click sets it ', placed.labels.length === 1 && placed.labels[0] === '40',
    placed.labels.join(',') || 'none'],
  ['and it is ready to type  ', placed.focused.includes('sketch-label-field'), placed.focused || 'nothing focused'],
  ['it takes one away        ', looseAfter === looseBefore - 1,
    `${looseBefore} → ${looseAfter} degrees of freedom`],
  ['typing over it holds     ', typed.dims.includes('length1') &&
    typed.dims[typed.dims.indexOf('length1') + 1] === 55 && typed.error === null,
    typed.error ?? typed.dims.join(',')],
  ['the drawing says so too  ', typed.labels.includes('55'), typed.labels.join(',')],
  ['and the node grew a port ', typed.ports.includes('length1'), typed.ports.join(',')],
  ['a radius lays out its lead', radius.labels.some((value) => value.startsWith('R')),
    radius.labels.join(',') || 'none'],
];
for (const [name, ok, extra] of dimensionChecks) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${extra}`);
}

// A sketch outlives the dimensions it no longer has. Removing a rule takes its
// number with it, and what is left has to be a document that opens again.
console.log('');
console.log('reopening one:');

await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  graph.addNode('sketch.constrained', {
    id: 'sk',
    inputs: {
      points: [0, 0, 40, 0, 25, 20],
      entities: [['line', 0, 1], ['line', 1, 2], ['line', 2, 0]],
      constraints: [['lockU', 0, 'originU'], ['lockV', 0, 'originV'], ['horizontal', 0]],
      dims: ['originU', 0, 'originV', 0],
    },
  });
  graph.connect({ node: 'xy', port: 'plane' }, { node: 'sk', port: 'plane' });
  await window.__settle();
});

await page.evaluate(() => window.wirecad.select('sk'));
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Edit Sketch', exact: true }).click();
const reopenPanel = page.locator('.sketch-panel');
await reopenPanel.waitFor({ state: 'visible', timeout: 10_000 });

// Dimension the base, then think better of it and remove the rule.
const baseAt = await page.evaluate(() => {
  const points = window.wirecad.sketch.solvedPoints();
  return window.wirecad.screenOfSketch(
    (points[0].u + points[1].u) / 2,
    (points[0].v + points[1].v) / 2,
  );
});
await page.mouse.click(baseAt.x, baseAt.y);
await page.locator('.toolbar').getByRole('button', { name: 'Dimension', exact: true }).click();
const settle = { x: baseAt.x, y: baseAt.y + 70 };
await page.mouse.move(settle.x, settle.y);
await page.mouse.click(settle.x, settle.y);
await page.waitForTimeout(400);
const withDimension = await page.evaluate(() =>
  Object.keys(window.wirecad.graph.requireNode('sk').inputs).filter((k) => k.startsWith('d_')),
);

await reopenPanel.locator('.sketch-row').last().locator('.sketch-remove').click();
await reopenPanel.getByRole('button', { name: 'Finish', exact: true }).click();

const left = await page.evaluate(async () => {
  await window.__settle();
  // Autosave is debounced; give it its moment.
  await new Promise((r) => setTimeout(r, 1200));
  return {
    inputs: Object.keys(window.wirecad.graph.requireNode('sk').inputs).filter((k) => k.startsWith('d_')),
    saved: window.localStorage.getItem('wirecad.autosave.v1') ?? '',
  };
});

await page.reload({ waitUntil: 'domcontentloaded' });
await page
  .locator('#kernel-status')
  .filter({ hasText: 'kernel ready' })
  .waitFor({ timeout: 180_000 });

const reopened = await page.evaluate(() => ({
  nodes: window.wirecad.graph.allNodes().map((n) => n.type),
  problem: window.wirecad.autosaveProblem(),
  panel: document.querySelector('.startup-error') !== null,
}));

const reopenChecks = [
  ['a dimension makes a port  ', withDimension.length === 3, withDimension.join(',')],
  ['removing it takes it away ', left.inputs.length === 2, left.inputs.join(',')],
  ['the session comes back    ', reopened.nodes.includes('sketch.constrained') &&
    reopened.problem === null, reopened.problem ?? reopened.nodes.join(',')],
  ['and the app starts at all ', !reopened.panel, reopened.panel ? 'startup failed' : 'started'],
];
for (const [name, ok, extra] of reopenChecks) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${extra}`);
}

// ------------------------------------------------------------- an arc

// A fresh page: a line along the bottom and an arc drawn over it with the Arc
// tool — start, end, then a point it bends through — close a half disc.
console.log('drawing an arc:');
const shots = process.env.SHOTS_DIR ?? null;
const check = (name, ok, extra) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${extra}`);
};
await page.reload({ waitUntil: 'domcontentloaded' });
await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
await page.evaluate(async () => {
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
  };
  window.wirecad.graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  await window.__settle();
});
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.locator('.feature-dialog select').first().selectOption({ label: 'XY Plane' });
await page.getByRole('button', { name: 'Create', exact: true }).click();
const arcPanel = page.locator('.sketch-panel');
await arcPanel.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);

const clickUV = async (u, v, what) => {
  const at = await page.evaluate(([u, v]) => window.wirecad.screenOfSketch(u, v), [u, v]);
  const over = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName ?? null, [at.x, at.y]);
  if (over !== 'CANVAS') throw new Error(`${what} is over ${over}, not the drawing`);
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(60);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(200);
};
await page.locator('.toolbar').getByRole('button', { name: 'Line', exact: true }).click();
await clickUV(-20, 0, 'the line start');
await clickUV(20, 0, 'the line end');
await page.keyboard.press('Escape');
await page.locator('.toolbar').getByRole('button', { name: 'Arc', exact: true }).click();
await clickUV(20, 0, 'the arc start');
await clickUV(-20, 0, 'the arc end');
// Moving towards the bend shows the arc before it is placed.
const bendAt = await page.evaluate(() => window.wirecad.screenOfSketch(0, 20));
await page.mouse.move(bendAt.x, bendAt.y);
await page.waitForTimeout(200);
if (shots) await page.screenshot({ path: `${shots}/arc-preview.png` });
await clickUV(0, 20, 'the bend');
const arcSketch = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'sketch.constrained');
  return {
    entities: (graph.inputValue(node.id, 'entities') ?? []).map((row) => row[0]),
    points: graph.inputValue(node.id, 'points') ?? [],
    error: window.wirecad.reports().find((r) => r.nodeId === node.id)?.error ?? null,
  };
});
check(
  'the Arc tool draws an arc, which closes a loop with the line under it',
  arcSketch.entities.join(',') === 'line,arc' && arcSketch.error === null,
  `${arcSketch.entities.join(',')} · ${arcSketch.error ?? 'no error'}`,
);
if (shots) await page.screenshot({ path: `${shots}/arc-drawn.png` });
await arcPanel.getByRole('button', { name: 'Finish', exact: true }).click();
await page.waitForTimeout(400);

await page.evaluate(() => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'sketch.constrained');
  window.wirecad.select(node.id);
});
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
const disc = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const mesh = window.wirecad.meshes().find((m) => m.kind === 'solid');
  if (mesh === undefined) return null;
  const p = mesh.positions;
  const ix = mesh.indices;
  let total = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3;
    const b = ix[i + 1] * 3;
    const c = ix[i + 2] * 3;
    total +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(total) / 6;
});
const wanted = ((Math.PI * 400) / 2) * 10;
// A mesh of a curved face is a little short of the true volume.
check(
  'and extruded it is a half disc of radius 20',
  disc !== null && Math.abs(disc - wanted) / wanted < 0.01,
  `${disc?.toFixed(0)} mm3, wanted about ${wanted.toFixed(0)}`,
);
if (shots) await page.screenshot({ path: `${shots}/arc-extruded.png` });

// ---------------------------------------------------------- a tangent

// A line, and an arc drawn on from its end bending a little the wrong way:
// picked together, Tangent turns the join smooth.
console.log('making a join tangent:');
await page.evaluate(async () => {
  window.wirecad.graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  await window.__settle();
});
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.locator('.feature-dialog select').first().selectOption({ label: 'XY Plane' });
await page.getByRole('button', { name: 'Create', exact: true }).click();
await arcPanel.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
const sketchTool = (name) => page.locator('.toolbar').getByRole('button', { name, exact: true }).click();
await sketchTool('Line');
await clickUV(-20, -10, 'the line start');
await clickUV(0, -10, 'the line end');
await page.keyboard.press('Escape');
await sketchTool('Arc');
await clickUV(0, -10, 'the arc start, on the end of the line');
await clickUV(0, 10, 'the arc end');
await clickUV(12, 0, 'the bend');
await sketchTool('Select');
await clickUV(-10, -10, 'the line');
await clickUV(12, 0, 'the arc');
await sketchTool('Tangent');
await page.waitForTimeout(600);
const joined = await page.evaluate(() => {
  const { graph, sketch } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'sketch.constrained');
  const entities = graph.inputValue(node.id, 'entities');
  const line = entities.find((row) => row[0] === 'line');
  const arc = entities.find((row) => row[0] === 'arc');
  const p = sketch.solvedPoints();
  const shared = [line[1], line[2]].find((i) => i === arc[2] || i === arc[3]);
  const far = shared === line[1] ? line[2] : line[1];
  const along = { u: p[shared].u - p[far].u, v: p[shared].v - p[far].v };
  const radial = { u: p[shared].u - p[arc[1]].u, v: p[shared].v - p[arc[1]].v };
  return {
    constraints: graph.inputValue(node.id, 'constraints'),
    shared: shared !== undefined,
    cos:
      (along.u * radial.u + along.v * radial.v) /
      (Math.hypot(along.u, along.v) * Math.hypot(radial.u, radial.v)),
    glyphs: window.wirecad.sketch.drawnRules().map((g) => g.kind),
  };
});
check(
  'Tangent on a line and the arc drawn on from it adds the relation',
  joined.shared && joined.constraints.some((row) => row[0] === 'tangent'),
  JSON.stringify(joined.constraints),
);
check(
  'and the line meets the arc square to its radius',
  Math.abs(joined.cos) < 1e-4,
  `cosine ${joined.cos.toExponential(2)} · glyphs ${JSON.stringify(joined.glyphs)}`,
);
if (shots) {
  const middle = await page.evaluate(() => window.wirecad.screenOfSketch(-4, 0));
  await page.mouse.move(middle.x, middle.y);
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(80);
  }
  await page.mouse.move(middle.x + 300, middle.y + 120);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/tangent.png` });
}

// ------------------------------------------------------------- a spline

// Four clicks round the origin and a fifth back on the first: a closed spline,
// which extrudes as a solid whose volume is the area the sketch drew it with.
console.log('drawing a spline:');
await arcPanel.getByRole('button', { name: 'Finish', exact: true }).click();
await page.waitForTimeout(400);
await page.evaluate(async () => {
  window.wirecad.graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  await window.__settle();
});
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.locator('.feature-dialog select').first().selectOption({ label: 'XY Plane' });
await page.getByRole('button', { name: 'Create', exact: true }).click();
await arcPanel.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
await sketchTool('Spline');
const knots = [
  [20, 0],
  [0, 14],
  [-20, 0],
  [0, -8],
];
for (const [u, v] of knots) await clickUV(u, v, `the spline point at ${u}, ${v}`);
// Towards the first point again, the preview closes round to it.
const firstAt = await page.evaluate(() => window.wirecad.screenOfSketch(20, 0));
await page.mouse.move(firstAt.x, firstAt.y);
await page.waitForTimeout(200);
if (shots) await page.screenshot({ path: `${shots}/spline-closing.png` });
await clickUV(20, 0, 'the first spline point again, to close it');
const drawnSpline = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'sketch.constrained');
  return {
    entities: graph.inputValue(node.id, 'entities') ?? [],
    error: window.wirecad.reports().find((r) => r.nodeId === node.id)?.error ?? null,
  };
});
const spline = drawnSpline.entities.find((row) => row[0] === 'spline');
check(
  'the Spline tool, closed on its first point, draws one closed spline through the four',
  drawnSpline.entities.length === 1 && spline !== undefined && spline[1] === spline[2] && spline.length === 6 &&
    drawnSpline.error === null,
  `${JSON.stringify(drawnSpline.entities)} · ${drawnSpline.error ?? 'no error'}`,
);
if (shots) {
  await page.mouse.move(5, 300);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/spline-drawn.png` });
}
await arcPanel.getByRole('button', { name: 'Finish', exact: true }).click();
await page.waitForTimeout(400);
await page.evaluate(() => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'sketch.constrained');
  window.wirecad.select(node.id);
});
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
const splineBody = await page.evaluate(async () => {
  window.wirecad.select(null);
  await window.__settle();
  const mesh = window.wirecad.meshes().find((m) => m.kind === 'solid');
  if (mesh === undefined) return null;
  const p = mesh.positions;
  const ix = mesh.indices;
  let total = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3;
    const b = ix[i + 1] * 3;
    const c = ix[i + 2] * 3;
    total +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(total) / 6;
});
// The area inside the same curve the sketch drew, worked out here from its
// Bézier spans: the chain the sketch hands the kernel.
const splineArea = (() => {
  const pts = knots.map(([u, v]) => ({ u, v }));
  const n = pts.length;
  const at = (i) => pts[((i % n) + n) % n];
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const d = (a, b) => Math.hypot(b.u - a.u, b.v - a.v) ** 0.5;
    const [d1, d2, d3] = [d(p0, p1), d(p1, p2), d(p2, p3)];
    const b1 = {
      u: (d1 * d1 * p2.u - d2 * d2 * p0.u + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1.u) / (3 * d1 * (d1 + d2)),
      v: (d1 * d1 * p2.v - d2 * d2 * p0.v + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1.v) / (3 * d1 * (d1 + d2)),
    };
    const b2 = {
      u: (d3 * d3 * p1.u - d2 * d2 * p3.u + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2.u) / (3 * d3 * (d3 + d2)),
      v: (d3 * d3 * p1.v - d2 * d2 * p3.v + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2.v) / (3 * d3 * (d3 + d2)),
    };
    let prev = p1;
    for (let k = 1; k <= 400; k++) {
      const t = k / 400;
      const w = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      const q = {
        u: w[0] * p1.u + w[1] * b1.u + w[2] * b2.u + w[3] * p2.u,
        v: w[0] * p1.v + w[1] * b1.v + w[2] * b2.v + w[3] * p2.v,
      };
      twice += prev.u * q.v - q.u * prev.v;
      prev = q;
    }
  }
  return Math.abs(twice) / 2;
})();
const splineWanted = splineArea * 10;
check(
  'and extruded it is the solid the sketch drew',
  splineBody !== null && Math.abs(splineBody - splineWanted) / splineWanted < 0.01,
  `${splineBody?.toFixed(0)} mm3, wanted about ${splineWanted.toFixed(0)}`,
);
if (shots) await page.screenshot({ path: `${shots}/spline-extruded.png` });

// ------------------------------------------------- a spline held tangent

// A line along the bottom and a spline over the top from one end of it to the
// other. Tangent on the two holds the first end they share, and again the
// second; each end's weight is a port on the node, and the solid follows it.
console.log('holding a spline tangent:');
if (await arcPanel.isVisible()) await arcPanel.getByRole('button', { name: 'Finish', exact: true }).click();
await page.waitForTimeout(400);
await page.evaluate(async () => {
  window.wirecad.graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.graph.addNode('plane.xy', { id: 'xy', label: 'XY Plane' });
  await window.__settle();
});
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Create Sketch', exact: true }).click();
await page.locator('.feature-dialog select').first().selectOption({ label: 'XY Plane' });
await page.getByRole('button', { name: 'Create', exact: true }).click();
await arcPanel.waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
await sketchTool('Line');
await clickUV(-20, 0, 'the line start');
await clickUV(20, 0, 'the line end');
await page.keyboard.press('Escape');
await sketchTool('Spline');
await clickUV(20, 0, 'the spline start, on the end of the line');
await clickUV(6, 14, 'a spline point');
await clickUV(-12, 10, 'a spline point');
await clickUV(-20, 0, 'the spline end, on the start of the line');
await page.keyboard.press('Enter');
await sketchTool('Select');
const hint = () => page.locator('.sketch-hint').innerText();
// A click on one of the spline's own points picks the point, so the spline is
// clicked partway between two of them, where the sketch draws it.
const onSpline = await page.evaluate(async () => {
  const { splineSamples } = await import('/src/sketch/spline.ts');
  const knots = [
    { u: 20, v: 0 },
    { u: 6, v: 14 },
    { u: -12, v: 10 },
    { u: -20, v: 0 },
  ];
  return splineSamples(knots, false)[24];
});
const pickBoth = async () => {
  await clickUV(0, 0, 'the line');
  await clickUV(onSpline.u, onSpline.v, 'the spline, between its points');
};
await pickBoth();
await sketchTool('Tangent');
await page.waitForTimeout(400);
const firstHint = await hint();
await pickBoth();
await sketchTool('Tangent');
await page.waitForTimeout(400);
await pickBoth();
await sketchTool('Tangent');
await page.waitForTimeout(400);
const thirdHint = await hint();
const held = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const node = graph.allNodes().find((n) => n.type === 'sketch.constrained');
  return {
    constraints: graph.inputValue(node.id, 'constraints'),
    weights: [graph.inputValue(node.id, 'd_weight1'), graph.inputValue(node.id, 'd_weight2')],
    glyphs: window.wirecad.sketch.drawnRules().filter((g) => g.kind === 'tangent').length,
    error: window.wirecad.reports().find((r) => r.nodeId === node.id)?.error ?? null,
  };
});
const rules = held.constraints.filter((row) => row[0] === 'splineTangent');
check(
  'Tangent on a spline and a line holds one shared end, and picked again the other',
  rules.length === 2 && rules[0][3] !== rules[1][3] && held.error === null && held.glyphs === 2,
  `${JSON.stringify(rules)} · ${held.glyphs} marks · ${held.error ?? 'no error'}`,
);
check('each end comes with a weight of 1, a port on the node', held.weights.join(',') === '1,1', held.weights.join(','));
check('the hint says where the weight is', /weight1, is 1/.test(firstHint), firstHint);
check('a third time, it says both ends are held', /both ends .* held already/.test(thirdHint), thirdHint);
if (shots) await page.screenshot({ path: `${shots}/spline-tangent.png` });

await arcPanel.getByRole('button', { name: 'Finish', exact: true }).click();
await page.waitForTimeout(400);
await page.evaluate(() => {
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'sketch.constrained');
  window.wirecad.select(node.id);
});
await page.getByRole('button', { name: 'Extrude', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible', timeout: 10_000 });
await page.waitForTimeout(800);
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
const volumeAt = (weight) =>
  page.evaluate(async (weight) => {
    const { graph } = window.wirecad;
    const node = graph.allNodes().find((n) => n.type === 'sketch.constrained');
    window.wirecad.select(null);
    if (weight !== null) graph.setInput(node.id, 'd_weight1', weight);
    await window.__settle();
    const error = window.wirecad.reports().find((r) => r.nodeId === node.id)?.error ?? null;
    const mesh = window.wirecad.meshes().find((m) => m.kind === 'solid');
    if (mesh === undefined) return { volume: null, error };
    const p = mesh.positions;
    const ix = mesh.indices;
    let total = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const a = ix[i] * 3;
      const b = ix[i + 1] * 3;
      const c = ix[i + 2] * 3;
      total +=
        p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return { volume: Math.abs(total) / 6, error };
  }, weight);
const atOne = await volumeAt(null);
const atThree = await volumeAt(3);
check(
  'a heavier weight swells the end out further, and the solid grows',
  atOne.volume !== null && atThree.volume !== null && atThree.volume > atOne.volume * 1.02 && atThree.error === null,
  `${atOne.volume?.toFixed(0)} mm3 at 1, ${atThree.volume?.toFixed(0)} at 3 · ${atThree.error ?? 'no error'}`,
);
if (shots) await page.screenshot({ path: `${shots}/spline-tangent-extruded.png` });
const atZero = await volumeAt(0);
check('a weight of 0 is refused, saying what it is for', /must be more than 0/.test(atZero.error ?? ''), atZero.error ?? 'no error');

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
