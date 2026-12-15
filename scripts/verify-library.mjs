/**
 * Checks the design library, driven through its panel with clicks and keys,
 * against a stand-in for GitHub (`src/testing/fake-github.ts`) that the
 * page's requests to api.github.com are routed to.
 *
 *   npm run dev
 *   npm run verify:library
 */
import { chromium } from 'playwright';
import { FakeGitHub } from '../src/testing/fake-github.ts';

const url = process.env.WIRECAD_URL ?? 'http://localhost:5173/';
const executablePath = process.env.CHROMIUM_PATH;
const shots = process.env.SHOTS_DIR ?? null;

const github = new FakeGitHub('maker', 'wirecad-library', 'github_pat_test');

const browser = await chromium.launch({
  ...(executablePath === undefined ? {} : { executablePath }),
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.route('https://api.github.com/**', async (route) => {
  const request = route.request();
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, accept, content-type, x-github-api-version',
    'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE',
  };
  if (request.method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: cors });
    return;
  }
  const headers = request.headers();
  const reply = github.handle(request.method(), request.url(), headers.authorization ?? null, headers.accept ?? null, request.postData());
  await route.fulfill({ status: reply.status, body: reply.body, contentType: reply.contentType, headers: cors });
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));

let failures = 0;
const check = (name, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} → ${detail}`);
};

const start = async () => {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#kernel-status').filter({ hasText: 'kernel ready' }).waitFor({ timeout: 180_000 });
};
await start();
// A clean browser: no library, no recent designs, no open design.
await page.evaluate(() => {
  for (const key of Object.keys(localStorage)) if (key.startsWith('wirecad.library')) localStorage.removeItem(key);
});
await start();

const panel = page.locator('.library-panel');
const openPanel = async () => {
  if (!(await panel.isVisible())) await libraryButton().click();
};
const libraryButton = () => page.locator('.toolbar-actions').getByRole('button', { name: 'Library', exact: true });
const ask = panel.locator('.library-ask');
const title = page.locator('.document-title');
const idle = () => panel.locator('.library-busy').waitFor({ state: 'hidden', timeout: 15_000 });
const tile = (name) => panel.locator('.library-tile').filter({ has: page.locator('.library-name', { hasText: new RegExp(`^${name}$`) }) });
const tileMenu = async (name, action) => {
  await tile(name).first().locator('.library-more').click();
  await page.locator('.menu').getByRole('button', { name: action }).click();
};
const setDistance = (value) =>
  page.evaluate((v) => {
    const { graph } = window.wirecad;
    const extrude = graph.allNodes().find((node) => node.type === 'solid.extrude');
    graph.setInput(extrude.id, 'distance', v);
    return extrude.id;
  }, value);
const distance = () =>
  page.evaluate(() => {
    const { graph } = window.wirecad;
    const extrude = graph.allNodes().find((node) => node.type === 'solid.extrude');
    return graph.inputValue(extrude.id, 'distance');
  });
const titleText = async () => (await title.locator('span').allTextContents()).join(' ');
const waitForTitle = async (pattern) => {
  for (let i = 0; i < 40; i++) {
    if (pattern.test((await titleText()) ?? '')) return;
    await page.waitForTimeout(100);
  }
};

// ---------------------------------------------------------------- connect

await openPanel();
await panel.waitFor({ state: 'visible' });
check('unconnected, the panel asks for a repository and a token', await panel.locator('.library-connect').isVisible(), 'connect form shown');

await panel.locator('input[name="owner"]').fill('maker');
await panel.locator('input[name="repo"]').fill('wirecad-library');
await panel.locator('input[name="token"]').fill('wrong');
await panel.getByRole('button', { name: 'Connect', exact: true }).click();
await idle();
const refused = (await panel.locator('.library-error').textContent()) ?? '';
check('a wrong token is refused, and it says so', /did not accept the token/.test(refused), refused);

await panel.getByRole('button', { name: 'Disconnect' }).click();
await panel.locator('input[name="owner"]').fill('maker/wirecad-library');
await panel.locator('input[name="token"]').fill('github_pat_test');
await panel.getByRole('button', { name: 'Connect', exact: true }).click();
await idle();
check(
  'connected to an empty repository, the library says nothing is saved yet',
  /Nothing saved yet/.test((await panel.locator('.library-empty').textContent()) ?? ''),
  (await panel.textContent())?.slice(0, 120),
);

// ---------------------------------------------------------------- save

await page.keyboard.press('Escape');
await page.locator('#viewport canvas').click({ position: { x: 900, y: 300 } });
await page.keyboard.press('Control+s');
await ask.waitFor({ state: 'visible' });
await ask.locator('input').fill('Bracket');
await ask.getByRole('button', { name: 'Save', exact: true }).click();
await idle();
await waitForTitle(/v1/);
let files = github.filesText();
check(
  'Ctrl+S on an unsaved design asks for a name, and saves it with a picture as one commit',
  files.has('designs/Bracket.json') && files.has('designs/Bracket.png') && github.commits.size === 2,
  `${[...files.keys()].join(', ')} · ${github.commits.size} commits`,
);
check('the toolbar names it, with its version, and nothing unsaved', (await titleText()) === 'Bracket v1', await titleText());

await setDistance(14);
await waitForTitle(/unsaved/);
check('a change marks it unsaved', /unsaved/.test((await titleText()) ?? ''), await titleText());
await page.keyboard.press('Escape');
await page.keyboard.press('Control+s');
await waitForTitle(/^Bracket v2$/);
files = github.filesText();
check(
  'Ctrl+S again saves in place, as version 2',
  (await titleText()) === 'Bracket v2' && JSON.parse(files.get('designs/Bracket.json')).graph.nodes.some((n) => n.inputs?.distance === 14),
  await titleText(),
);

// ---------------------------------------------------------------- folders

await openPanel();
await idle();
await panel.getByRole('button', { name: 'New folder' }).click();
await ask.locator('input').fill('Parts');
await ask.getByRole('button', { name: 'Make' }).click();
await idle();
check('a new folder shows as one', (await panel.locator('.library-folder').count()) === 1, `${await panel.locator('.library-folder').count()} folders`);

await tileMenu('Bracket', 'Move to…');
await ask.locator('select').selectOption('Parts');
await ask.getByRole('button', { name: 'Move' }).click();
await idle();
files = github.filesText();
check(
  'a design moves into a folder with its picture',
  files.has('designs/Parts/Bracket.json') && files.has('designs/Parts/Bracket.png') && !files.has('designs/Bracket.json'),
  [...files.keys()].join(', '),
);
await setDistance(16);
await page.keyboard.press('Control+s');
await idle();
await waitForTitle(/^Bracket v\d+$/);
check('saved, it is no longer marked unsaved', /^Bracket v3$/.test(await titleText()), await titleText());
files = github.filesText();
check(
  'and the open design follows it: the next save goes there, not back where it was',
  files.has('designs/Parts/Bracket.json') && !files.has('designs/Bracket.json') && JSON.parse(files.get('designs/Parts/Bracket.json')).graph.nodes.some((n) => n.inputs?.distance === 16),
  `${[...files.keys()].join(', ')} · ${await titleText()}`,
);

await tile('Parts').click();
check('a folder opens with a click, and the path above says where', (await panel.locator('.library-crumb.is-here').textContent()) === 'Parts', await panel.locator('.library-crumbs').textContent());
if (shots !== null) await page.screenshot({ path: `${shots}/library-folder.png` });

// ---------------------------------------------------------------- stale

const theirs = JSON.parse(files.get('designs/Parts/Bracket.json'));
theirs.graph.nodes.find((n) => n.type === 'solid.extrude').inputs.distance = 99;
github.writeDirect('designs/Parts/Bracket.json', JSON.stringify(theirs, null, 2), 'Saved on the laptop');
await setDistance(18);
await page.keyboard.press('Escape');
await page.keyboard.press('Control+s');
await ask.waitFor({ state: 'visible' });
const warning = (await ask.textContent()) ?? '';
files = github.filesText();
check(
  'a save over a change made elsewhere is refused, and theirs is kept',
  /changed somewhere else/.test(warning) && JSON.parse(files.get('designs/Parts/Bracket.json')).graph.nodes.some((n) => n.inputs?.distance === 99),
  warning.slice(0, 90),
);
if (shots !== null) await page.screenshot({ path: `${shots}/library-stale.png` });
await ask.getByRole('button', { name: 'Save as a copy…' }).click();
await ask.locator('input').fill('Bracket mine');
await ask.getByRole('button', { name: 'Save', exact: true }).click();
await idle();
await waitForTitle(/^Bracket mine/);
files = github.filesText();
check(
  'saved as a copy instead, beside theirs',
  files.has('designs/Parts/Bracket mine.json') && /^Bracket mine v1$/.test((await titleText()) ?? ''),
  `${[...files.keys()].filter((p) => p.endsWith('.json')).join(', ')} · ${await titleText()}`,
);

// ---------------------------------------------------------------- versions

// A change not saved anywhere, so opening another version has to ask first.
await setDistance(21);
await waitForTitle(/unsaved/);
await openPanel();
await idle();
await tileMenu('Bracket', 'Versions…');
await idle();
const versions = await panel.locator('.library-version').count();
check('the versions of a design are listed, newest first', versions === 4, `${versions} versions: ${(await panel.locator('.library-version-number').allTextContents()).join(' ')}`);
if (shots !== null) await page.screenshot({ path: `${shots}/library-versions.png` });
await panel.locator('.library-version').last().getByRole('button', { name: 'Open' }).click();
// The design on screen has unsaved changes: opening asks first.
const asked = await ask.getByRole('button', { name: 'Open', exact: true }).isVisible({ timeout: 2000 }).catch(() => false);
check('opening over unsaved changes asks first', asked, asked ? 'asked' : 'opened without asking');
if (asked) await ask.getByRole('button', { name: 'Open', exact: true }).click();
await idle();
await page.waitForTimeout(300);
check(
  'an old version opens as unsaved, so saving it restores it',
  ![99, 18, 21].includes(await distance()) && /unsaved/.test((await titleText()) ?? ''),
  `distance ${await distance()} · ${await titleText()}`,
);

// ---------------------------------------------------------------- reload

await openPanel();
await idle();
await panel.locator('.library-crumb', { hasText: /^Library$/ }).click();
await tile('Bracket mine').first().click();
// The old version on screen is unsaved, so this asks too.
await ask.getByRole('button', { name: 'Open', exact: true }).click();
await idle();
await waitForTitle(/^Bracket mine v1$/);
await page.waitForTimeout(800);
await start();
await waitForTitle(/Bracket mine/);
check('after a reload the design is still the open one, with nothing unsaved', /^Bracket mine v1$/.test((await titleText()) ?? ''), await titleText());
await openPanel();
await idle();
const recent = await panel.locator('.library-recent .library-name').allTextContents();
check('and the library is still connected, with what was opened last listed as recent', recent[0] === 'Bracket mine', recent.join(', '));
if (shots !== null) await page.screenshot({ path: `${shots}/library-recent.png` });

// ---------------------------------------------------------------- follow

// A version saved somewhere else — here, written straight into the fake
// repository, as a model building by command would publish one — appears on
// its own, with the camera left where it was.
await page.keyboard.press('Escape');
const view = () =>
  page.evaluate(() => {
    const camera = window.wirecad.viewport.camera;
    return { x: camera.position.x, y: camera.position.y, z: camera.position.z, zoom: camera.zoom };
  });
const before = await view();
const publishElsewhere = (value, message) => {
  const doc = JSON.parse(github.filesText().get('designs/Parts/Bracket mine.json'));
  doc.graph.nodes.find((n) => n.type === 'solid.extrude').inputs.distance = value;
  github.writeDirect('designs/Parts/Bracket mine.json', JSON.stringify(doc, null, 2), message);
};
const waitFor = async (test, ms) => {
  for (let waited = 0; waited < ms; waited += 250) {
    if (await test()) return true;
    await page.waitForTimeout(250);
  }
  return false;
};
publishElsewhere(33, 'Built by command');
const followed = await waitFor(async () => (await distance()) === 33, 12_000);
await waitForTitle(/^Bracket mine v2$/);
check('a version published elsewhere appears on its own, saved, as the next version', followed && /^Bracket mine v2$/.test(await titleText()), `distance ${await distance()} · ${await titleText()}`);
if (shots !== null) await page.screenshot({ path: `${shots}/library-followed.png` });
const after = await view();
check(
  'and the camera stays where it was',
  ['x', 'y', 'z', 'zoom'].every((k) => Math.abs(after[k] - before[k]) < 1e-6),
  `${JSON.stringify(before)} → ${JSON.stringify(after)}`,
);
await page.keyboard.press('Control+z');
const undone = await distance();
await page.keyboard.press('Control+Shift+z');
check('it can be undone, like any change', undone === 18 && (await distance()) === 33, `undo → ${undone}, redo → ${await distance()}`);

// With changes of the person's own, a newer version is not put over them.
await setDistance(44);
await waitForTitle(/unsaved/);
publishElsewhere(55, 'Built by command again');
await page.waitForTimeout(9_000);
const status = (await page.locator('#kernel-status').textContent()) ?? '';
check(
  'unsaved changes here are never overwritten; it says a newer version is waiting',
  (await distance()) === 44 && status.includes('newer version'),
  `distance ${await distance()} · ${status}`,
);
if (shots !== null) await page.screenshot({ path: `${shots}/library-follow.png` });

// ---------------------------------------------------------------- delete

await openPanel();
await idle();
await tile('Parts').click();
await tileMenu('Bracket', 'Delete…');
await ask.getByRole('button', { name: 'Delete', exact: true }).click();
await idle();
files = github.filesText();
check(
  'a design deleted goes, with its picture; the other stays',
  !files.has('designs/Parts/Bracket.json') && !files.has('designs/Parts/Bracket.png') && files.has('designs/Parts/Bracket mine.json'),
  [...files.keys()].join(', '),
);

console.log(pageErrors.length === 0 ? 'no page errors' : pageErrors.slice(0, 3));
await browser.close();
if (failures > 0 || pageErrors.length > 0) process.exitCode = 1;
