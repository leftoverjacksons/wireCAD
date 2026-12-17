// The `wirecad` command, run as a model would run it, publishing to a library
// that is a bare repository on disk. No network, and a browser only for `look`
// and for reading its pictures' pixels: what it shows
// is that a design built by command is measured right, lands in the library as
// the files the app reads, versions as the app versions, and refuses to write
// over a design changed elsewhere.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('./wirecad.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'wirecad-'));
const remote = join(root, 'remote.git');
const work = join(root, 'work');
const other = join(root, 'other');
mkdirSync(work);
execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch', 'main', remote]);

let browser = null;
/**
 * The share of the first tile of a `look` picture that is hatching, and that is
 * the body's orange. With `quarters`, the share of each quarter about the
 * middle that is orange instead.
 */
async function tileOf(file, quarters = false) {
  if (browser === null) {
    const { chromium } = await import('playwright');
    browser = await chromium.launch(
      process.env.CHROMIUM_PATH === undefined ? {} : { executablePath: process.env.CHROMIUM_PATH },
    );
  }
  const page = await browser.newPage();
  try {
    return await page.evaluate(
      async ({ data, quarters }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        // The sheet's margin is 8 pixels and a tile is 640 by 480.
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;
        const context = canvas.getContext('2d');
        context.drawImage(image, -8, -8);
        const { data: pixels } = context.getImageData(0, 0, 640, 480);
        // The caption covers the top left; left out of every count.
        const counted = (x, y) => y > 40;
        const orange = (r, g, b) => r > 120 && r > g * 1.3 && g > b * 1.5;
        const hatchLight = (r, g, b) => r > 225 && g > 225 && b > 225;
        const tally = { hatch: 0, body: 0, n: 0 };
        const parts = { upperLeft: [0, 0], upperRight: [0, 0], lowerLeft: [0, 0], lowerRight: [0, 0] };
        for (let y = 0; y < 480; y++) {
          for (let x = 0; x < 640; x++) {
            if (!counted(x, y)) continue;
            const i = (y * 640 + x) * 4;
            const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
            tally.n++;
            if (hatchLight(r, g, b)) tally.hatch++;
            if (orange(r, g, b)) tally.body++;
            // A margin about the middle and its lines, where edges are drawn.
            if (Math.abs(x - 320) < 12 || Math.abs(y - 240) < 12) continue;
            const part = parts[`${y < 240 ? 'upper' : 'lower'}${x < 320 ? 'Left' : 'Right'}`];
            part[1]++;
            if (orange(r, g, b)) part[0]++;
          }
        }
        if (quarters) return Object.fromEntries(Object.entries(parts).map(([k, [o, n]]) => [k, +(o / n).toFixed(3)]));
        return { hatch: +(tally.hatch / tally.n).toFixed(3), body: +(tally.body / tally.n).toFixed(3) };
      },
      { data: readFileSync(file).toString('base64'), quarters },
    );
  } finally {
    await page.close();
  }
}

let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || detail === '' ? '' : ` — ${detail}`}`);
  if (!ok) failed++;
}

function wirecad(...args) {
  const run = spawnSync('node', [launcher, ...args], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, WIRECAD_LIBRARY_REMOTE: remote },
  });
  return { ok: run.status === 0, out: `${run.stdout}${run.stderr}` };
}

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=Elsewhere', '-c', 'user.email=e@example.com', ...args], {
    encoding: 'utf8',
  }).trim();
}

try {
  check('the library is taken while still empty', wirecad('library', 'me/designs').out.includes('0 designs'));
  wirecad('new');
  wirecad('add', 'sketch.rectangle', 'width=60', 'height=40', '--id', 'r');
  wirecad('add', 'solid.extrude', 'distance=10', '--id', 'plate', '--label', 'Plate');
  const built = wirecad('connect', 'r', 'plate/profile');
  check(
    'a plate built by command is measured',
    built.out.includes('volume 24000 mm³') && built.out.includes('6 faces, 12 edges'),
    built.out,
  );

  const refused = wirecad('set', 'plate', 'length=5');
  check(
    'an input the node does not have is refused by name',
    !refused.ok && refused.out.includes('distance'),
    refused.out,
  );

  const first = wirecad('publish', 'Parts/Plate', '-m', 'Plate 60 by 40');
  check('publishing into a folder', first.ok && first.out.includes('designs/Parts/Plate.json'), first.out);

  git(root, 'clone', '--quiet', remote, other);
  const saved = JSON.parse(readFileSync(join(other, 'designs/Parts/Plate.json'), 'utf8'));
  check(
    'what is published is a wireCAD design',
    Array.isArray(saved.graph?.nodes) && saved.graph.nodes.length === 2,
    Object.keys(saved).join(),
  );

  wirecad('set', 'plate', 'distance=12');
  const second = wirecad('publish');
  check('publishing again needs no name', second.ok, second.out);
  git(other, 'pull', '--quiet');
  const log = git(other, 'log', '--format=%s', '--', 'designs/Parts/Plate.json').split('\n');
  check(
    'each publish is a version',
    log.length === 2 && log[1] === 'Plate 60 by 40' && log[0].includes('(by command)'),
    log.join(' | '),
  );

  // The app saves a picture beside a design; a version written by command has none.
  writeFileSync(join(other, 'designs/Parts/Plate.png'), 'picture');
  git(other, 'add', '.');
  git(other, 'commit', '--quiet', '-m', 'Picture');
  git(other, 'push', '--quiet');
  wirecad('set', 'plate', 'distance=13');
  const third = wirecad('publish');
  git(other, 'pull', '--quiet');
  check(
    'a picture of an older version is taken away',
    third.ok && !existsSync(join(other, 'designs/Parts/Plate.png')),
    third.out,
  );

  // Drawn by wireCAD in a headless browser, and that picture published with
  // the version it is of.
  const png = (file) => existsSync(file) && readFileSync(file).subarray(1, 4).toString() === 'PNG';
  const picture = join(work, '.wirecad/look.png');

  // The plate is now 60 × 40 × 13 from the origin. A section square to the
  // front shows the whole of it cut: hatching, where uncut it is all face.
  const whole = wirecad('look', 'front');
  const wholeTile = await tileOf(picture);
  const cut = wirecad('look', '--section', 'y=20', 'front');
  const cutTile = await tileOf(picture);
  check(
    'a section hatches where the plate is cut, and an uncut view has no hatching',
    whole.ok &&
      cut.ok &&
      wholeTile.hatch < 0.001 &&
      wholeTile.body > 0.02 &&
      cutTile.hatch > 0.01 &&
      cutTile.body < 0.001,
    `${whole.out}${cut.out} uncut ${JSON.stringify(wholeTile)}, cut ${JSON.stringify(cutTile)}`,
  );
  // Kept the side the camera is on, the front face is seen whole and nothing cut.
  wirecad('look', '--section', 'y<20', 'front');
  const keptTile = await tileOf(picture);
  check(
    'a section says which side it keeps',
    keptTile.hatch < 0.001 && keptTile.body > 0.02,
    JSON.stringify(keptTile),
  );

  // A 10 mm cube about the top face's corner at the origin, seen from above:
  // the plate is the quarter up and to the right of the middle, and nowhere else.
  const detail = wirecad('look', '--at', '0,0,13', '--size', '10', 'top');
  const quarters = await tileOf(picture, true);
  check(
    'a detail view frames the cube about the point, not the whole model',
    detail.ok && quarters.upperRight > 0.95 && quarters.upperLeft < 0.05 && quarters.lowerRight < 0.05,
    `${detail.out} ${JSON.stringify(quarters)}`,
  );
  const refusedLook = wirecad('look', '--section', 'w=3');
  check(
    'a section that is not a plane is refused, saying what one looks like',
    !refusedLook.ok && refusedLook.out.includes('x=47'),
    refusedLook.out,
  );

  const looked = wirecad('look');
  check('look draws the design', looked.ok && png(join(work, '.wirecad/look.png')), looked.out);
  const pictured = wirecad('publish', '-m', 'With its picture');
  git(other, 'pull', '--quiet');
  check(
    'a version published as it was drawn takes the picture with it',
    pictured.ok && png(join(other, 'designs/Parts/Plate.png')),
    pictured.out,
  );

  // Changed elsewhere, as the app would after the owner saves it.
  const elsewhere = JSON.parse(readFileSync(join(other, 'designs/Parts/Plate.json'), 'utf8'));
  writeFileSync(join(other, 'designs/Parts/Plate.json'), JSON.stringify(elsewhere, null, 1));
  git(other, 'commit', '--quiet', '-am', 'Saved in the app');
  git(other, 'push', '--quiet');
  wirecad('set', 'plate', 'distance=14');
  const stale = wirecad('publish');
  check(
    'a design changed elsewhere is not written over',
    !stale.ok && stale.out.includes('changed in the library'),
    stale.out,
  );

  const taken = wirecad('publish', 'Plate thicker');
  check(
    'it can be published under another name',
    taken.ok && taken.out.includes('designs/Plate thicker.json'),
    taken.out,
  );
  const listed = wirecad('ls');
  check(
    'the library lists both',
    listed.out.includes('Parts/') && listed.out.includes('Plate thicker.json'),
    listed.out,
  );

  const pulled = wirecad('pull', 'Plate');
  check('pulling the changed one reads it', pulled.ok && pulled.out.includes('volume 31200 mm³'), pulled.out);
  wirecad('set', 'plate', 'distance=15');
  const after = wirecad('publish');
  check('and it can then be published over', after.ok, after.out);

  // Without --id the name is the first word; it was once dropped, and the
  // first member taken for the name.
  const grouped = wirecad('group', 'Plate parts', 'r', 'plate');
  check(
    'a group made without an id keeps its name and every member',
    grouped.ok && grouped.out.includes('"Plate parts": 2 nodes'),
    grouped.out,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
  await browser?.close();
}

if (failed > 0) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log('all passed');
