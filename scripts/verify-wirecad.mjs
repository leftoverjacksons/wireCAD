// The `wirecad` command, run as a model would run it, publishing to a library
// that is a bare repository on disk. No browser and no network: what it shows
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
  const looked = wirecad('look');
  const png = (file) => existsSync(file) && readFileSync(file).subarray(1, 4).toString() === 'PNG';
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
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failed > 0) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log('all passed');
