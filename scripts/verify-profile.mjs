/**
 * Checks that a drawn profile is one node carrying its own named dimensions,
 * shown on the node, and that it makes a body on screen. What editing or
 * wiring a dimension does to the geometry is checked without a browser, in
 * src/nodes/solid.kernel.test.ts.
 *
 *   npm run dev
 *   npm run verify:profile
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
    for (let i = 0; i < 600; i++) {
      await new Promise((r) => setTimeout(r, 100));
      if (window.wirecad.solves() <= before) continue;
      const seen = window.wirecad.solves();
      await new Promise((r) => setTimeout(r, 300));
      if (window.wirecad.solves() === seen) return;
    }
    throw new Error(
      `solve did not settle (before=${before}, now=${window.wirecad.solves()}, pending=${window.wirecad.pending()})`,
    );
  };
});

let result;
try {
  result = await page.evaluate(async () => {
    const { graph } = window.wirecad;
    graph.restore({ version: 1, nodes: [], edges: [] });

    graph.addNode('sketch.polygon', {
      id: 'prof',
      inputs: { points: [0, 0, 60, 0, 60, 40, 0, 40] },
    });
    graph.addNode('solid.extrude', { id: 'body', inputs: { distance: 20 } });
    graph.connect({ node: 'prof', port: 'profile' }, { node: 'body', port: 'profile' });
    await window.__settle();

    const rows = [...document.querySelectorAll('.node[data-node-id="prof"] .node-row')].length;
    const labels = [...document.querySelectorAll('.node[data-node-id="prof"] .port-label')].map(
      (el) => el.textContent,
    );
    const badge =
      document.querySelector('.node[data-node-id="prof"] .node-kind')?.textContent ?? null;
    const error = window.wirecad.reports().find((r) => r.nodeId === 'body')?.error ?? null;
    const solid = window.wirecad.meshes().some((m) => m.nodeId === 'body' && m.kind === 'solid');

    return { rows, labels, badge, error, solid };
  });
} catch (thrown) {
  console.log('solver never returned:', String(thrown).split('\n')[0]);
  console.log('status bar says     :', await page.locator('#kernel-status').innerText());
  await browser.close();
  process.exit(1);
}

console.log(' ', `profile node badge: ${result.badge}`);
console.log(' ', `port rows: ${result.rows}`);
console.log(' ', `labels: ${JSON.stringify(result.labels)}`);

// Trapezoid area is the mean of the parallel sides times the span.
// What the dimensions do to the geometry — one corner moved by typing or by a
// wire — is checked on the real kernel in src/nodes/solid.kernel.test.ts.
const checks = [
  ['dimensions appear, named  ', result.labels.join(',').includes('P2 U'), ''],
  ['one node, not a tree      ', result.badge === 'Profile', String(result.badge)],
  ['it makes a body on screen ', result.solid && result.error === null, result.error ?? ''],
];

let failures = 0;
for (const [name, ok, extra] of checks) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`);
}

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
