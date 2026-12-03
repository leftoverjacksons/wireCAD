/**
 * Checks that clicking a node says what it is responsible for: its result put
 * back on screen as a ghost when something later has replaced it, and the edges
 * lit up when the node only points at some.
 *
 *   npm run dev
 *   npm run verify:ghost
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
  // Who is on screen, and which of them are ghosts rather than the model.
  window.__shown = async () => {
    await window.__settle();
    const { graph, viewport } = window.wirecad;
    // The viewport keys what it draws by body, `node/port`; name the node.
    const name = (key) => {
      const id = String(key).split('/')[0];
      return graph.getNode(id)?.label ?? graph.getNode(id)?.type ?? id;
    };
    return {
      shown: window.wirecad.visible().map(name).sort(),
      ghosts: [...(viewport.ghosts ?? new Map())].map(([id, mode]) => `${name(id)}:${mode}`).sort(),
    };
  };
  window.__pick = (label) => {
    const node = window.wirecad.graph.allNodes().find((n) => (n.label ?? n.type) === label);
    window.wirecad.select(node?.id ?? null);
    return node?.id ?? null;
  };
});

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

// The starter: a profile, a body, a bore profile, the bored body.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  await window.__settle();
});

const plain = await page.evaluate(() => window.__shown());
check('only the model, to start ', plain.shown.join(',') === 'Bore' && plain.ghosts.length === 0,
  `${plain.shown.join(',')} · ${plain.ghosts.join(',') || 'no ghosts'}`);

await page.evaluate(() => window.__pick('Body profile'));
const profile = await page.evaluate(() => window.__shown());
check('a used-up profile returns', profile.shown.includes('Body profile') &&
  profile.ghosts.includes('Body profile:faint'),
  `${profile.shown.join(',')} · ${profile.ghosts.join(',')}`);

await page.evaluate(() => window.__pick('Body'));
const body = await page.evaluate(() => window.__shown());
check('so does a replaced body  ', body.shown.includes('Body') && body.ghosts.includes('Body:faint'),
  `${body.shown.join(',')} · ${body.ghosts.join(',')}`);

await page.evaluate(() => window.wirecad.select(null));
const cleared = await page.evaluate(() => window.__shown());
check('and clicking off ends it ', cleared.shown.join(',') === 'Bore' && cleared.ghosts.length === 0,
  `${cleared.shown.join(',')} · ${cleared.ghosts.join(',') || 'no ghosts'}`);

// A fillet on three edges, so there is a list of edges to point at them.
await page.getByRole('button', { name: 'Solid', exact: true }).click();
await page.getByRole('button', { name: 'Fillet', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible' });

const verticals = await page.evaluate(() => {
  const bore = window.wirecad.graph.allNodes().find((n) => n.label === 'Bore');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === bore?.id);
  if (mesh === undefined) return [];
  return mesh.edges
    .map((edge, index) => ({ index, edge }))
    .filter(({ edge }) => Math.abs(edge.direction.z) > 0.9 && edge.length > 15)
    .slice(0, 3)
    .map(({ edge }) => window.wirecad.viewport.screenPositionOf(edge.midpoint));
});
for (const at of verticals) {
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
}
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(600);

// The fillet keeps its three edges itself; its row's button brings them out as
// a node of their own, wired back in, which is what is selected next.
const folded = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
  const row = document.querySelector(`.node[data-node-id="${fillet?.id}"] .port-list`);
  return { nodes: graph.allNodes().length, row: row?.textContent ?? null, fillet: fillet?.id ?? null };
});
check('the fillet holds its edges', folded.row?.startsWith('3 edges') === true &&
  !(await page.evaluate(() => window.wirecad.graph.allNodes().some((n) => n.type === 'edge.selection'))),
  folded.row ?? 'no list row');
const expand = page.locator(`.node[data-node-id="${folded.fillet}"] .port-fold[data-fold="out"]`);
const expandBox = await expand.boundingBox();
const reaches = expandBox === null ? false : await page.evaluate(({ x, y }) =>
  document.elementFromPoint(x, y)?.closest('.port-fold') !== null,
  { x: expandBox.x + expandBox.width / 2, y: expandBox.y + expandBox.height / 2 });
if (!reaches) throw new Error('the expand button cannot be clicked where it is drawn');
await expand.click();
await page.waitForTimeout(400);
const expanded = await page.evaluate(() => {
  const { graph } = window.wirecad;
  const out = graph.allNodes().find((n) => n.type === 'edge.selection');
  const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
  const wire = fillet === undefined ? undefined : graph.incomingEdge(fillet.id, 'edges');
  return { label: out?.label ?? null, wired: wire?.from.node === out?.id && out !== undefined };
});
check('expand brings them out    ', expanded.label === '3 edges' && expanded.wired,
  `${expanded.label ?? 'no node'} · ${expanded.wired ? 'wired in' : 'not wired'}`);
await page.screenshot({ path: process.env.SHOT ?? '/dev/null' }).catch(() => {});

await page.evaluate(() => window.__pick('3 edges'));
const edges = await page.evaluate(async () => {
  const shown = await window.__shown();
  const { graph, viewport } = window.wirecad;
  const bore = graph.allNodes().find((n) => n.label === 'Bore');
  return {
    ...shown,
    lit: viewport.chosenEdges?.get(`${bore?.id}/solid`)?.size ?? 0,
  };
});
check('a selection lights edges ', edges.lit === verticals.length, `${edges.lit} of ${verticals.length} lit`);
check('on the body it came from ', edges.ghosts.includes('Bore:edges'),
  edges.ghosts.join(',') || 'no ghosts');

await page.evaluate(() => window.wirecad.select(null));
const after = await page.evaluate(async () => {
  const shown = await window.__shown();
  const { graph, viewport } = window.wirecad;
  const bore = graph.allNodes().find((n) => n.label === 'Bore');
  return { ...shown, lit: viewport.chosenEdges?.get(`${bore?.id}/solid`)?.size ?? 0 };
});
check('and lets go of them after', after.lit === 0 && after.ghosts.length === 0,
  `${after.lit} lit · ${after.ghosts.join(',') || 'no ghosts'}`);

// Folded back, the node goes, the fillet holds the same edges, and rounds the same.
const beforeFold = await page.evaluate(async () => {
  await window.__settle();
  const fillet = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.fillet');
  return window.wirecad.meshes().find((m) => m.nodeId === fillet?.id)?.faces.length ?? -1;
});
await page.locator(`.node[data-node-id="${folded.fillet}"] .port-fold[data-fold="in"]`).click();
const refolded = await page.evaluate(async () => {
  await window.__settle();
  const { graph } = window.wirecad;
  const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
  const held = graph.inputValue(fillet.id, 'edges');
  return {
    selections: graph.allNodes().filter((n) => n.type === 'edge.selection').length,
    held: Array.isArray(held) ? held.length : 0,
    wired: graph.incomingEdge(fillet.id, 'edges') !== undefined,
    faces: window.wirecad.meshes().find((m) => m.nodeId === fillet.id)?.faces.length ?? -1,
  };
});
check('fold takes them back in   ', refolded.selections === 0 && refolded.held === 21 && !refolded.wired &&
  refolded.faces === beforeFold,
  `${refolded.selections} selection nodes · ${refolded.held} numbers · ${refolded.faces} faces, ${beforeFold} before`);

// A fillet is responsible for its rounding, not for the body it handed on.
await page.evaluate(() => window.__pick('solid.fillet'));
const filletSelected = await page.evaluate(async () => {
  const shown = await window.__shown();
  const { graph, viewport } = window.wirecad;
  const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === fillet?.id);
  return {
    ...shown,
    lit: viewport.litFaces === fillet?.id,
    made: mesh?.featureFaces?.length ?? 0,
    faces: mesh?.faces.length ?? 0,
  };
});
check('a fillet names its faces ', filletSelected.made === 3 && filletSelected.faces > 3,
  `${filletSelected.made} of ${filletSelected.faces}`);
check('lit on the model itself  ', filletSelected.lit && filletSelected.ghosts.length === 0,
  `${filletSelected.lit ? 'lit' : 'not lit'} · ${filletSelected.ghosts.join(',') || 'no ghosts'}`);

// Put something after it, and the same selection shows only those faces.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
  graph.addNode('solid.shell', {
    id: 'shell',
    label: 'Shell',
    inputs: { thickness: 2, nx: 0, ny: 0, nz: 1, rank: 0 },
  });
  graph.connect({ node: fillet.id, port: 'result' }, { node: 'shell', port: 'solid' });
  window.wirecad.select(fillet.id);
  await window.__settle();
});
const superseded = await page.evaluate(async () => {
  const shown = await window.__shown();
  const { graph, viewport } = window.wirecad;
  const fillet = graph.allNodes().find((n) => n.type === 'solid.fillet');
  const ghost = [...(viewport.ghosts ?? new Map())].find(([key]) => key.startsWith(`${fillet?.id}/`));
  return { ...shown, mode: ghost?.[1] ?? null, lit: viewport.litFaces };
});
check('and just those when hidden', superseded.mode === 'faces' && superseded.lit === null,
  `${superseded.mode ?? 'nothing'} · ${superseded.shown.join(',')}`);

// The same question of a chamfer, which the kernel answers through another class.
await page.evaluate(async () => {
  const { graph } = window.wirecad;
  graph.restore({ version: 1, nodes: [], edges: [] });
  window.wirecad.starter(graph);
  await window.__settle();
});
await page.getByRole('button', { name: 'Chamfer', exact: true }).click();
await page.locator('.feature-dialog').waitFor({ state: 'visible' });
const topEdges = await page.evaluate(() => {
  const bore = window.wirecad.graph.allNodes().find((n) => n.label === 'Bore');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === bore?.id);
  return mesh.edges
    .map((edge, index) => ({ index, edge }))
    .filter(({ edge }) => Math.abs(edge.direction.z) > 0.9 && edge.length > 15)
    .slice(0, 2)
    .map(({ edge }) => window.wirecad.viewport.screenPositionOf(edge.midpoint));
});
for (const at of topEdges) {
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
}
await page.locator('.feature-dialog').getByRole('button', { name: 'Create', exact: true }).click();
await page.waitForTimeout(700);

const chamfer = await page.evaluate(async () => {
  await window.__settle();
  const node = window.wirecad.graph.allNodes().find((n) => n.type === 'solid.chamfer');
  const mesh = window.wirecad.meshes().find((m) => m.nodeId === node?.id);
  return { made: mesh?.featureFaces?.length ?? 0, error: window.wirecad.reports().find((r) => r.nodeId === node?.id)?.error ?? null };
});
check('a chamfer names its too  ', chamfer.made === topEdges.length,
  chamfer.error ?? `${chamfer.made} of ${topEdges.length}`);

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
