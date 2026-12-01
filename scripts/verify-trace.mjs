/**
 * Checks path tracing: that it is off where the GPU is emulated and turned on
 * by its button, that a still view gathers samples and the traced image takes
 * the bodies' pixels and no others, that moving the view drops back to the
 * rasterised bodies at once, and that turning it off puts them back exactly.
 * Then, with ?reuse=1, that a pixel's samples survive a camera move while its
 * surface stays in view, and are dropped where the view now shows something
 * else, so a moved view leaves no ghost.
 *
 * Slow: compiling the tracer's shader takes a minute or more in SwiftShader,
 * and each sample most of a second.
 *
 *   npm run dev
 *   npm run verify:trace
 */
import { chromium } from 'playwright';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.WIRECAD_SHOTS;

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
await page.waitForTimeout(2000);

let failures = 0;
function check(what, ok, detail = '') {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what} → ${detail}`);
}

const button = page.getByRole('button', { name: 'Path tracing' });
const samples = () => page.evaluate(() => window.wirecad.viewport.pathTracingSamples());

async function waitForSamples(atLeast, seconds) {
  const start = Date.now();
  while ((Date.now() - start) / 1000 < seconds) {
    const now = await samples();
    if (now >= atLeast) return now;
    await page.waitForTimeout(1000);
  }
  return samples();
}

/**
 * Two points to read: one that lands on a body, and one on the canvas well
 * away from anything, both reachable by a click rather than under a panel.
 */
const points = await page.evaluate(() => {
  const canvas = window.wirecad.viewport.canvas;
  const rect = canvas.getBoundingClientRect();
  let body = null;
  let empty = null;
  for (let y = rect.top + 20; y < rect.bottom - 20 && (body === null || empty === null); y += 9) {
    for (let x = rect.left + 20; x < rect.right - 20; x += 9) {
      if (document.elementFromPoint(x, y) !== canvas) continue;
      const hit = window.wirecad.faceAt(x, y);
      // Into a face, not on its border, where an edge line is drawn over it.
      const inside =
        hit !== null &&
        [-6, 6].every((d) => window.wirecad.faceAt(x + d, y)?.faceIndex === hit.faceIndex) &&
        [-6, 6].every((d) => window.wirecad.faceAt(x, y + d)?.faceIndex === hit.faceIndex);
      if (body === null && inside) body = { x, y };
      // The top-right corner holds only the background and the grid.
      if (empty === null && hit === null && x > rect.right - 120 && y > rect.top + 220) {
        empty = { x, y };
      }
    }
  }
  return { body, empty };
});
check('found a point on a body and one on nothing', points.body !== null && points.empty !== null,
  JSON.stringify(points));

/** The colours at the two points, read from what is actually on screen. */
async function colours() {
  const png = await page.screenshot();
  return page.evaluate(
    async ([data, at]) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const read = (p) => [...context.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data.slice(0, 3)];
      return { body: read(at.body), empty: read(at.empty) };
    },
    [png.toString('base64'), points],
  );
}
const difference = (a, b) => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]), 0);

const initially = await page.evaluate(() => ({
  software: window.wirecad.viewport.softwareRendering(),
  enabled: window.wirecad.viewport.pathTracingEnabled(),
}));
check('off by default where the GPU is emulated', initially.software && !initially.enabled,
  `${JSON.stringify(initially)} · pressed ${await button.getAttribute('aria-pressed')}`);

const raster = await colours();

// The startup reporter is for startup. Something going wrong later is not a
// failure to start.
await page.evaluate(() => { void Promise.reject(new Error('a late failure, on purpose')); });
await page.waitForTimeout(500);
const panel = await page.locator('.startup-error').count();
check('an error after startup does not say the app did not start', panel === 0, `${panel} panels`);
const late = pageErrors.findIndex((error) => error.includes('a late failure, on purpose'));
if (late >= 0) pageErrors.splice(late, 1);

await button.click();
const stored = await page.evaluate(() => localStorage.getItem('wirecad.trace'));
check('the button turns it on, and the choice is kept',
  (await button.getAttribute('aria-pressed')) === 'true' && stored === 'on', `stored ${stored}`);

const gathered = await waitForSamples(2, 300);
check('a still view gathers samples', gathered >= 2, `${gathered} samples`);
if (shots) await page.screenshot({ path: `${shots}/trace-1-traced.png` });

const traced = await colours();
check('the traced image takes over the bodies',
  difference(traced.body, raster.body) > 6, `${raster.body} → ${traced.body}`);
check('and leaves everything else as it was',
  difference(traced.empty, raster.empty) === 0, `${raster.empty} → ${traced.empty}`);

await button.click();
await page.waitForTimeout(1500);
const off = await colours();
check('turning it off puts the rasterised bodies back',
  (await samples()) === 0 && difference(off.body, raster.body) <= 3,
  `samples ${await samples()} · ${raster.body} → ${off.body}`);

await button.click();
const again = await waitForSamples(1, 120);
check('turned on again, it picks up without recompiling', again >= 1, `${again} samples`);

// A highlight is a tint over the body, not a material on it, so choosing a
// face neither restarts tracing nor stops the face showing as chosen.
const beforeHighlight = await samples();
const hit = await page.evaluate(([x, y]) => window.wirecad.faceAt(x, y), [points.body.x, points.body.y]);
const plainTraced = await colours();
await page.evaluate((h) => window.wirecad.viewport.setFaceHighlight(h), hit);
await page.waitForTimeout(3000);
const after = await samples();
const chosen = await colours();
check('highlighting a face does not restart tracing', after >= beforeHighlight && after > 0,
  `${beforeHighlight} samples before, ${after} after`);
// The face tint is cyan: it pulls the orange face towards blue.
check('and the face shows as highlighted over the traced image',
  chosen.body[2] - plainTraced.body[2] > 40, `${plainTraced.body} → ${chosen.body}`);
await page.evaluate(() => window.wirecad.viewport.setFaceHighlight(null));
await page.waitForTimeout(1500);
const cleared = await colours();
// The traced pixel itself keeps changing as samples arrive, by twenty levels
// or so at this count, so the test is which of the two it is nearer, by far.
check('and clearing it takes the tint away',
  difference(cleared.body, plainTraced.body) * 3 < difference(cleared.body, chosen.body),
  `${plainTraced.body} → ${chosen.body} → ${cleared.body}`);

await page.mouse.move(points.empty.x, points.empty.y);
await page.mouse.down();
await page.mouse.move(points.empty.x - 60, points.empty.y + 20, { steps: 4 });
await page.mouse.up();
const moving = await samples();
check('moving the view drops the traced image at once', moving === 0, `${moving} samples`);
const resumed = await waitForSamples(1, 120);
check('and it comes back once the view is still', resumed >= 1, `${resumed} samples`);

// A view that has stopped tracing, because it has all its samples, and is
// then moved: the old image must not stay where the model was. It did, from
// stage 2 until this check, because only a new sample replaced it and a
// converged view took none. The limit is lowered so this takes seconds.
async function convergeThenPan(on, probe) {
  await on.evaluate(() => { window.wirecad.viewport.pathTracing.sampleLimit = 4; });
  let count = 0;
  for (let waited = 0; waited < 120 && count < 4; waited += 1) {
    await on.waitForTimeout(1000);
    count = await on.evaluate(() => window.wirecad.viewport.pathTracingSamples());
  }
  await on.waitForTimeout(2000);
  const wasBody = await on.evaluate(([x, y]) => window.wirecad.faceAt(x, y) !== null, [probe.x, probe.y]);
  await on.mouse.move(points.empty.x, points.empty.y);
  await on.mouse.down({ button: 'right' });
  await on.mouse.move(points.empty.x + 300, points.empty.y, { steps: 4 });
  await on.mouse.up({ button: 'right' });
  // Until the pan's damping has run out: a ghost shows once the view rests,
  // and SwiftShader's slow frames make that take a while.
  let last = '';
  for (let waited = 0; waited < 60; waited += 1) {
    await on.waitForTimeout(1000);
    const now = await on.evaluate(() => window.wirecad.viewport.camera.position.toArray().join());
    if (now === last) break;
    last = now;
  }
  await on.waitForTimeout(3000);
  const bare = await on.evaluate(([x, y]) => window.wirecad.faceAt(x, y) === null, [probe.x, probe.y]);
  const pixel = async () => {
    const png = await on.screenshot();
    return on.evaluate(
      async ([data, p]) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return [...context.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data.slice(0, 3)];
      },
      [png.toString('base64'), probe],
    );
  };
  // What is on screen there, against what is there with no tracing at all: on
  // background the two are the same unless something traced was left behind.
  const traced = await pixel();
  const toggle = on.getByRole('button', { name: 'Path tracing' });
  await toggle.click();
  await on.waitForTimeout(1500);
  const plain = await pixel();
  await toggle.click();
  return { count, wasBody, bare, traced, plain, ghost: difference(traced, plain) > 6 };
}
const panned = await convergeThenPan(page, points.body);
check('a view that has finished tracing, then moved, leaves no old image behind',
  panned.count >= 4 && panned.wasBody && panned.bare && !panned.ghost, JSON.stringify(panned));

await page.reload({ waitUntil: 'domcontentloaded' });
await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
check('after a reload it is still on, because it was turned on',
  (await page.getByRole('button', { name: 'Path tracing' }).getAttribute('aria-pressed')) === 'true');

// What was rendered into a target does not survive a lost context, and the
// bodies' studio and occlusion both are. Tracing is on here, and stays off
// after the restore until a reload, so the bodies come back rasterised.
await page.waitForTimeout(2000);
await page.evaluate(() => {
  window.__lose = window.wirecad.viewport.canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
  window.__lose.loseContext();
});
await page.waitForTimeout(1000);
await page.evaluate(() => window.__lose.restoreContext());
await page.waitForTimeout(3000);
const restored = await colours();
check('a lost GL context comes back shaded as it was',
  difference(restored.body, raster.body) <= 3, `${raster.body} → ${restored.body}`);
await page.waitForTimeout(3000);
check('and tracing waits for a reload rather than resuming', (await samples()) === 0,
  `${await samples()} samples`);

const reusePage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
reusePage.on('pageerror', (error) => pageErrors.push(String(error)));
const reuseUrl = new URL(url);
reuseUrl.searchParams.set('reuse', '1');
await reusePage.goto(reuseUrl.href, { waitUntil: 'domcontentloaded' });
await reusePage.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
await reusePage.waitForTimeout(2000);
const reuseButton = reusePage.getByRole('button', { name: 'Path tracing' });
if ((await reuseButton.getAttribute('aria-pressed')) !== 'true') await reuseButton.click();
const historyAt = (p) =>
  reusePage.evaluate(([x, y]) => window.wirecad.viewport.pathTracingHistoryAt(x, y), [p.x, p.y]);
const sinceMove = () => reusePage.evaluate(() => window.wirecad.viewport.pathTracingSamples());

let still = 0;
for (let waited = 0; waited < 300 && still < 6; waited += 1) {
  await reusePage.waitForTimeout(1000);
  still = await sinceMove();
}
const before = await historyAt(points.body);
check('with reuse, a still view still gathers samples', before !== null && before.samples >= 6,
  JSON.stringify(before));

// A small orbit: the probe stays on the block, seen from a little further round.
await reusePage.mouse.move(points.empty.x, points.empty.y);
await reusePage.mouse.down();
await reusePage.mouse.move(points.empty.x - 25, points.empty.y + 8, { steps: 3 });
await reusePage.mouse.up();
await reusePage.waitForTimeout(400);
const moved = await sinceMove();
const carried = await historyAt(points.body);
const onBody = await reusePage.evaluate(([x, y]) => window.wirecad.faceAt(x, y) !== null, [points.body.x, points.body.y]);
check('a pixel whose surface stays in view keeps its samples through a move',
  onBody && carried !== null && carried.samples > moved + 1,
  `${carried?.samples} samples held, ${moved} taken since the move`);
check('but no more than sixteen of them while the view moves',
  carried !== null && carried.samples <= 17, `${carried?.samples}`);
if (shots) await reusePage.screenshot({ path: `${shots}/trace-2-moving.png` });

// A long pan: the block leaves the probe, which now looks at the background.
await reusePage.mouse.move(points.empty.x, points.empty.y);
await reusePage.mouse.down({ button: 'right' });
await reusePage.mouse.move(points.empty.x + 300, points.empty.y, { steps: 4 });
await reusePage.mouse.up({ button: 'right' });
await reusePage.waitForTimeout(3000);
const left = await historyAt(points.body);
const bare = await reusePage.evaluate(([x, y]) => window.wirecad.faceAt(x, y) === null, [points.body.x, points.body.y]);
check('where the view now shows something else, the old samples are gone',
  bare && left !== null && left.coverage < 0.05, JSON.stringify(left));

await reusePage.reload({ waitUntil: 'domcontentloaded' });
await reusePage.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
await reusePage.waitForTimeout(2000);
const reusePanned = await convergeThenPan(reusePage, points.body);
check('and with reuse, the same', reusePanned.count >= 4 && reusePanned.wasBody && reusePanned.bare && !reusePanned.ghost,
  JSON.stringify(reusePanned));

check('nothing threw on the page', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
