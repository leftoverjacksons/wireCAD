import { chromium } from 'playwright';
const S = process.argv[2];
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 200)); });
await page.goto('http://localhost:5173/?reuse=1', { waitUntil: 'domcontentloaded' });
await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180000 });
await page.waitForTimeout(2000);
const clip = { x: 600, y: 160, width: 560, height: 300 };
const v = (f, a) => page.evaluate(f, a);
const probe = { x: 760, y: 227 }, empty = { x: 1165, y: 227 };
await page.getByRole('button', { name: 'Path tracing' }).click();
const t0 = Date.now();
while (Date.now() - t0 < 300000) { await page.waitForTimeout(2000); if (await v(() => window.wirecad.viewport.pathTracingSamples()) >= 12) break; }
console.log('still: samples', await v(() => window.wirecad.viewport.pathTracingSamples()), 'probe', JSON.stringify(await v(([x, y]) => window.wirecad.viewport.pathTracingHistoryAt(x, y), [probe.x, probe.y])));
await page.screenshot({ path: `${S}/r-1-still.png`, clip });
// small orbit
await page.mouse.move(empty.x, empty.y); await page.mouse.down(); await page.mouse.move(empty.x - 25, empty.y + 8, { steps: 3 }); await page.mouse.up();
await page.waitForTimeout(300);
console.log('just after orbit: sinceMove', await v(() => window.wirecad.viewport.pathTracingSamples()), 'probe', JSON.stringify(await v(([x, y]) => window.wirecad.viewport.pathTracingHistoryAt(x, y), [probe.x, probe.y])));
await page.screenshot({ path: `${S}/r-2-after-orbit.png`, clip });
await page.waitForTimeout(6000);
console.log('6s later: sinceMove', await v(() => window.wirecad.viewport.pathTracingSamples()), 'probe', JSON.stringify(await v(([x, y]) => window.wirecad.viewport.pathTracingHistoryAt(x, y), [probe.x, probe.y])));
await page.screenshot({ path: `${S}/r-3-later.png`, clip });
// big pan with right drag
await page.mouse.move(empty.x, empty.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(empty.x + 300, empty.y, { steps: 4 }); await page.mouse.up({ button: 'right' });
await page.waitForTimeout(6000);
console.log('after pan: probe', JSON.stringify(await v(([x, y]) => window.wirecad.viewport.pathTracingHistoryAt(x, y), [probe.x, probe.y])), 'face under probe', JSON.stringify(await v(([x, y]) => window.wirecad.faceAt(x, y), [probe.x, probe.y])));
await page.screenshot({ path: `${S}/r-4-panned.png`, clip: { x: 600, y: 160, width: 680, height: 300 } });
await browser.close();
