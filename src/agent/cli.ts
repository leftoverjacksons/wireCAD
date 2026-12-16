import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Value } from '../core/types.js';
import type { OpenCascadeInstance } from '../geometry/kernel.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { designPath, nameOf, nameRefusal, thumbnailOf, viewFolder } from '../library/library.js';
import { createKernelRegistry } from '../nodes/kernel-nodes.js';
import { DesignSession, type Report } from './session.js';

/**
 * `wirecad`: a design built by command, for a model working in a terminal.
 *
 * The design being worked on is a file, `.wirecad/design.json` under the
 * directory it is run in, so each command is a separate process and nothing
 * lives between them but that file and `.wirecad/state.json`, which says what
 * library design it came from. Every change prints the evaluation after it.
 * `publish` writes it to the owner's library, where an open wireCAD that is
 * following it shows the change.
 */

const HELP = `wirecad — build a wireCAD design by command. Every change prints what the design now is.

  new                          start an empty design
  show                         the nodes, their inputs and wires, errors, and every body measured
  types [type…]                node types: inputs (with defaults and choices) and outputs
  add <type> [key=value…] [--id ID] [--label NAME]
                               add a node; values are JSON (numbers, strings, lists), or bare text
  set <node> key=value…        change inputs
  rename <node> <name>         what the node, and the body it makes, is called
  connect <node/port> <node/port>
                               wire an output to an input; a bare node means its first port
  disconnect <node/port>       take the wire off an input
  use <value> <node/port>      wire a parameter's or expression's value in through an avatar beside the input
  hide <node…> / unhide <node…>  the node's eye: hide a construction plane so it is not drawn across the part
  remove <node>                delete a node and its wires
  group <name> <node|group…> [--id ID] [--rolled]
                               gather nodes under a name; avatars that feed only them come along
  roll <group…> / unroll <group…>  show a group as one box, or open it into a frame
  ungroup <group>              let go of a group, keeping its nodes; group them again to add one
  look [view…]                 draw it as wireCAD does, into .wirecad/look.png: iso, front, top and right
                               unless views are named (iso rear front back left right top bottom); the
                               isometric one becomes the library's picture when published unchanged
    --at x,y,z --size mm       frame a cube of that size about a point: a detail
    --section x=47             cut by a plane and hatch the cut; x<47 / x>47 keep that side
  faces <node[/port]>          a body's faces, with the references Shell, Face Plane and Copy Face take
  edges <node[/port]>          a body's edges, with the references Fillet and Chamfer take

  library <owner/repo>         the GitHub repository designs are kept in (remembered)
  ls [folder]                  what is in the library
  pull <name or path>          work on a design from the library
  publish [name] [-m message]  save to the library, as its next version; an open wireCAD following it updates
  file <path>                  load a design from a .json file

  The design is kept in .wirecad/design.json between commands.`;

interface State {
  library?: string;
  /** The library design this is, and the version of it last read or written. */
  path?: string;
  sha?: string;
}

const HOME = join(process.cwd(), '.wirecad');
const DESIGN = join(HOME, 'design.json');
const LOOK = join(HOME, 'look.png');
/** The library's picture of the design, and which text of it the picture is of. */
const THUMBNAIL = join(HOME, 'thumbnail.png');
const THUMBNAIL_OF = join(HOME, 'thumbnail.for');
/** The checkout this bundle was built from (it runs from node_modules/.cache/wirecad/). */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Of the design alone: every save stamps the time it was saved into the text. */
function hashOf(text: string): string {
  const graph: unknown = (JSON.parse(text) as { graph?: unknown }).graph;
  return createHash('sha256').update(JSON.stringify(graph)).digest('hex');
}

/** The picture `look` took, if it is of exactly this text. */
function thumbnailFor(text: string): Buffer | null {
  if (!existsSync(THUMBNAIL) || !existsSync(THUMBNAIL_OF)) return null;
  return readFileSync(THUMBNAIL_OF, 'utf8') === hashOf(text) ? readFileSync(THUMBNAIL) : null;
}
const STATE = join(HOME, 'state.json');

function readState(): State {
  return existsSync(STATE) ? (JSON.parse(readFileSync(STATE, 'utf8')) as State) : {};
}

function writeState(state: State): void {
  mkdirSync(HOME, { recursive: true });
  writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
}

/**
 * The kernel, loaded as the kernel tests load it: the glue as CommonJS, given
 * the WebAssembly's bytes. The copy of the glue is remade beside the bundle
 * when missing, from whatever version is installed.
 */
async function loadKernel(): Promise<OpenCascadeInstance> {
  // Found from the bundle, which sits in the repository's node_modules, not
  // from wherever the command is run.
  const require = createRequire(import.meta.url);
  const source = require.resolve('opencascade.js/dist/opencascade.wasm.js');
  const wasm = join(dirname(source), 'opencascade.wasm.wasm');
  const cache = dirname(fileURLToPath(import.meta.url));
  const glue = join(cache, 'opencascade.wasm.cjs');
  if (!existsSync(glue)) {
    const text = readFileSync(source, 'utf8');
    const ending = /export\s+default\s+opencascade\s*;?\s*$/;
    if (!ending.test(text)) throw new Error(`${source} no longer ends in "export default opencascade;"`);
    mkdirSync(cache, { recursive: true });
    writeFileSync(glue, text.replace(ending, 'module.exports = opencascade;\n'));
  }
  const factory = require(glue) as (options: { wasmBinary: Uint8Array }) => Promise<OpenCascadeInstance>;
  return factory({ wasmBinary: readFileSync(wasm) });
}

/** Where the clone of the library is kept between commands. */
const CLONE = join(HOME, 'library');

function git(args: readonly string[], options: { input?: string } = {}): string {
  try {
    return execFileSync('git', ['-C', CLONE, ...args], {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(options.input === undefined ? {} : { input: options.input }),
    }).trim();
  } catch (thrown) {
    const failed = thrown as { stderr?: string; message: string };
    throw new Error(`git ${args[0]} failed: ${(failed.stderr ?? failed.message).trim()}`);
  }
}

/**
 * The library's files as they are on GitHub now: path to blob hash, the same
 * hashes GitHub's API gives, which is what the app compares against. The
 * clone is moved to the branch as it stands; nothing is ever left in it
 * between commands, so there is nothing of ours to lose by doing so.
 */
function freshFiles(state: State): Map<string, string> {
  if (state.library === undefined) throw new Error('No library yet — `library <owner/repo>` first');
  if (!existsSync(join(CLONE, '.git'))) cloneLibrary(state.library);
  git(['fetch', '--quiet', 'origin']);
  const branch = defaultBranch();
  const files = new Map<string, string>();
  if (branch === null) return files;
  git(['checkout', '--quiet', '-B', branch, `origin/${branch}`]);
  git(['reset', '--quiet', '--hard', `origin/${branch}`]);
  for (const line of git(['ls-tree', '-r', 'HEAD']).split('\n')) {
    const match = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (match !== null) files.set(match[2]!, match[1]!);
  }
  return files;
}

function cloneLibrary(name: string): void {
  mkdirSync(HOME, { recursive: true });
  try {
    // The suites point this at a repository on disk; nothing else should need to.
    const remote = process.env.WIRECAD_LIBRARY_REMOTE ?? `https://github.com/${name}.git`;
    execFileSync('git', ['clone', '--quiet', remote, CLONE], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (thrown) {
    const failed = thrown as { stderr?: Buffer; message: string };
    throw new Error(
      `Could not clone ${name}: ${(failed.stderr?.toString() ?? failed.message).trim()}\n` +
        'In a cloud session the repository has to be added to the session first.',
    );
  }
}

/** The branch designs are saved on, or null while the repository has no commit. */
function defaultBranch(): string | null {
  try {
    return git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
  } catch {
    // An empty repository has no HEAD to point at; nor does an old clone.
    const remote = git(['branch', '-r'])
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (remote.length === 0) return null;
    return remote.some((line) => line === 'origin/main') ? 'main' : remote[0]!.replace(/^origin\//, '');
  }
}

/**
 * One design written as one commit and pushed, refused if what is there is
 * not the version this one was made from. A push beaten by another is tried
 * again on top of it, with the same check.
 */
function commitDesign(state: State, path: string, text: string, expected: string | null, message: string): string {
  for (let attempt = 0; attempt < 4; attempt++) {
    const files = freshFiles(state);
    const now = files.get(path) ?? null;
    if (now !== expected) {
      throw new Error(
        expected === null
          ? `There is already a design at ${path} — \`pull\` it to work on it, or choose another name`
          : `${nameOf(path)} was changed in the library since it was pulled — \`pull\` it again, or publish under another name`,
      );
    }
    const branch = defaultBranch() ?? 'main';
    const file = join(CLONE, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    git(['add', '--', path]);
    // A picture of this version if `look` took one; otherwise none, since a
    // picture of an earlier version would mislead.
    const picture = thumbnailFor(text);
    if (picture !== null) {
      writeFileSync(join(CLONE, thumbnailOf(path)), picture);
      git(['add', '--', thumbnailOf(path)]);
    } else if (files.has(thumbnailOf(path))) git(['rm', '--quiet', '--', thumbnailOf(path)]);
    const empty = files.size === 0;
    const author = gitAuthor();
    git([...author, 'commit', '--quiet', '-m', message]);
    try {
      git(['push', '--quiet', 'origin', `HEAD:${branch}`]);
    } catch (thrown) {
      if (empty) throw thrown;
      continue;
    }
    return git(['rev-parse', `HEAD:${path}`]);
  }
  throw new Error('The library kept changing while publishing — try again');
}

/** Whoever git says this is; failing that, a name that says what wrote it. */
function gitAuthor(): string[] {
  try {
    git(['config', 'user.email']);
    return [];
  } catch {
    return ['-c', 'user.name=wireCAD (by command)', '-c', 'user.email=wirecad@users.noreply.github.com'];
  }
}

/** `key=value` pairs, each value JSON where it reads as JSON, and plain text otherwise. */
function parseInputs(pairs: readonly string[]): Record<string, Value> {
  const inputs: Record<string, Value> = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at <= 0) throw new Error(`"${pair}" is not key=value`);
    const raw = pair.slice(at + 1);
    let value: Value;
    try {
      value = JSON.parse(raw) as Value;
    } catch {
      value = raw;
    }
    inputs[pair.slice(0, at)] = value;
  }
  return inputs;
}

function takeFlag(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  if (at < 0) return undefined;
  const value = args[at + 1];
  if (value === undefined) throw new Error(`${flag} needs a value`);
  args.splice(at, 2);
  return value;
}

const fmt = (n: number): string => (Math.abs(n) < 1e-9 ? '0' : String(Math.round(n * 1000) / 1000));

function printReport(report: Report): void {
  if (report.errors.length === 0) console.log(`ok · ${report.nodes} nodes`);
  for (const error of report.errors) console.log(`ERROR ${error.node} (${error.label}): ${error.error}`);
  for (const body of report.bodies) {
    const size = `${fmt(body.max.x - body.min.x)} × ${fmt(body.max.y - body.min.y)} × ${fmt(body.max.z - body.min.z)}`;
    const from = `(${fmt(body.min.x)}, ${fmt(body.min.y)}, ${fmt(body.min.z)})`;
    const to = `(${fmt(body.max.x)}, ${fmt(body.max.y)}, ${fmt(body.max.z)})`;
    const amount = body.form === 'solid' ? `volume ${fmt(body.volume)} mm³` : `area ${fmt(body.area)} mm²`;
    console.log(
      `body ${body.body} "${body.name}": ${body.form}, ${amount}, ${size} mm from ${from} to ${to}, ${body.faces} faces, ${body.edges} edges`,
    );
  }
}

function printDesign(session: DesignSession): void {
  for (const group of session.graph.allGroups()) {
    const within = group.parent === undefined ? '' : ` in ${group.parent}`;
    const state = group.collapsed === true ? ' (rolled up)' : '';
    console.log(`group ${group.id} "${group.label ?? ''}"${within}${state}: ${group.members.join(' ')}`);
  }
  for (const node of session.graph.allNodes()) {
    const label = node.label === undefined ? '' : ` "${node.label}"`;
    const inputs = Object.entries(node.inputs)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
      .join(' ');
    console.log(`${node.id}${label}: ${node.type}${inputs === '' ? '' : ` ${inputs}`}`);
    for (const edge of session.graph.allEdges().filter((each) => each.to.node === node.id)) {
      console.log(`  ${edge.to.port} ← ${edge.from.node}/${edge.from.port}`);
    }
  }
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command === undefined || command === 'help' || command === '--help') {
    console.log(HELP);
    return;
  }

  // Library commands that need no kernel go first, so they answer fast.
  const state = readState();
  if (command === 'library') {
    const name = rest[0];
    if (name === undefined || !/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Error('library needs owner/repo');
    if (state.library !== name && existsSync(CLONE)) {
      execFileSync('rm', ['-rf', CLONE]);
    }
    const files = freshFiles({ library: name });
    writeState({ library: name });
    const designs = [...files.keys()].filter((p) => p.startsWith('designs/') && p.endsWith('.json'));
    console.log(`library ${name}: ${designs.length} designs`);
    return;
  }
  if (command === 'look') {
    if (!existsSync(DESIGN)) throw new Error('Nothing to look at yet — `new` and build first');
    const text = readFileSync(DESIGN, 'utf8');
    const run = spawnSync(
      process.execPath,
      [join(ROOT, 'scripts', 'look.mjs'), DESIGN, LOOK, '--thumbnail', THUMBNAIL, ...rest],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    if (run.status !== 0) throw new Error('Could not draw it (above is why)');
    writeFileSync(THUMBNAIL_OF, hashOf(text));
    console.log(`drawn: ${LOOK}`);
    return;
  }
  if (command === 'ls') {
    const view = viewFolder(freshFiles(state), rest[0] ?? '');
    for (const sub of view.folders) console.log(`${sub}/`);
    for (const design of view.designs) console.log(design.path.slice('designs/'.length));
    if (view.folders.length + view.designs.length === 0) console.log('(empty)');
    return;
  }

  const kernel = await loadKernel();
  const session = new DesignSession(kernel, createKernelRegistry(kernel));
  if (existsSync(DESIGN)) session.load(readFileSync(DESIGN, 'utf8'));
  const save = (): void => {
    mkdirSync(HOME, { recursive: true });
    writeFileSync(DESIGN, session.text());
  };

  switch (command) {
    case 'new': {
      session.clear();
      save();
      writeState({ library: state.library });
      console.log('empty design');
      return;
    }
    case 'file': {
      const path = rest[0];
      if (path === undefined) throw new Error('file needs a path');
      session.load(readFileSync(path, 'utf8'));
      save();
      writeState({ library: state.library });
      printReport(session.report());
      return;
    }
    case 'show': {
      printDesign(session);
      printReport(session.report());
      return;
    }
    case 'types': {
      console.log(JSON.stringify(session.types(rest), null, 1));
      return;
    }
    case 'add': {
      const args = [...rest];
      const id = takeFlag(args, '--id');
      const label = takeFlag(args, '--label');
      const [type, ...pairs] = args;
      if (type === undefined) throw new Error('add needs a node type');
      const made = session.add(type, parseInputs(pairs), {
        ...(id === undefined ? {} : { id }),
        ...(label === undefined ? {} : { label }),
      });
      save();
      console.log(`added ${made}`);
      printReport(session.report());
      return;
    }
    case 'set': {
      const [node, ...pairs] = rest;
      if (node === undefined) throw new Error('set needs a node');
      session.set(node, parseInputs(pairs));
      save();
      printReport(session.report());
      return;
    }
    case 'rename': {
      const [node, ...words] = rest;
      if (node === undefined || words.length === 0) throw new Error('rename needs a node and a name');
      session.rename(node, words.join(' '));
      save();
      printReport(session.report());
      return;
    }
    case 'hide':
    case 'unhide': {
      if (rest.length === 0) throw new Error(`${command} needs a node`);
      for (const node of rest) session.setShown(node, command === 'unhide');
      save();
      printReport(session.report());
      return;
    }
    case 'connect': {
      const [from, to] = rest;
      if (from === undefined || to === undefined) throw new Error('connect needs <node/port> <node/port>');
      session.connect(from, to);
      save();
      printReport(session.report());
      return;
    }
    case 'use': {
      const [source, to] = rest;
      if (source === undefined || to === undefined) throw new Error('use needs <parameter or expression> <node/port>');
      const avatar = session.use(source, to);
      save();
      console.log(`avatar ${avatar} of ${source} → ${to}`);
      printReport(session.report());
      return;
    }
    case 'disconnect': {
      if (rest[0] === undefined) throw new Error('disconnect needs <node/port>');
      session.disconnect(rest[0]);
      save();
      printReport(session.report());
      return;
    }
    case 'group': {
      const args = [...rest];
      const rolled = args.includes('--rolled');
      const at = args.indexOf('--id');
      const id = at === -1 ? undefined : args[at + 1];
      const words = args.filter((word, index) => word !== '--rolled' && index !== at && index !== at + 1);
      const [label, ...members] = words;
      if (label === undefined || members.length === 0) throw new Error('group needs a name and what goes in it');
      const made = session.group(label, members, { ...(id === undefined ? {} : { id }), rolled });
      save();
      console.log(`group ${made} "${label}": ${session.graph.nodesIn(made).length} nodes`);
      printReport(session.report());
      return;
    }
    case 'ungroup': {
      if (rest[0] === undefined) throw new Error('ungroup needs a group');
      session.ungroup(rest[0]);
      save();
      printReport(session.report());
      return;
    }
    case 'roll':
    case 'unroll': {
      if (rest.length === 0) throw new Error(`${command} needs a group`);
      for (const group of rest) session.setRolled(group, command === 'roll');
      save();
      printReport(session.report());
      return;
    }
    case 'remove': {
      if (rest[0] === undefined) throw new Error('remove needs a node');
      session.remove(rest[0]);
      save();
      printReport(session.report());
      return;
    }
    case 'faces': {
      if (rest[0] === undefined) throw new Error('faces needs a node');
      for (const face of session.faces(rest[0])) console.log(JSON.stringify(face));
      return;
    }
    case 'edges': {
      if (rest[0] === undefined) throw new Error('edges needs a node');
      for (const edge of session.edges(rest[0])) console.log(JSON.stringify(edge));
      return;
    }
    case 'pull': {
      const wanted = rest[0];
      if (wanted === undefined) throw new Error('pull needs a design name or path');
      const files = freshFiles(state);
      const designs = [...files.keys()].filter((path) => path.startsWith('designs/') && path.endsWith('.json'));
      const path =
        designs.find((each) => each === wanted || each === `designs/${wanted}` || each === designPath('', wanted)) ??
        designs.find((each) => nameOf(each) === wanted);
      if (path === undefined) throw new Error(`No design "${wanted}" — \`ls\` lists them`);
      session.load(readFileSync(join(CLONE, path), 'utf8'));
      save();
      writeState({ library: state.library, path, sha: files.get(path)! });
      console.log(`pulled ${path}`);
      printReport(session.report());
      return;
    }
    case 'publish': {
      const args = [...rest];
      const message = takeFlag(args, '-m');
      let path = state.path;
      let expected: string | null = state.sha ?? null;
      if (args[0] !== undefined) {
        // `Parts/Plate`: the last part names the design, the rest are folders.
        const parts = args[0].split('/');
        for (const part of parts) {
          const refusal = nameRefusal(part);
          if (refusal !== null) throw new Error(refusal);
        }
        const named = designPath(parts.slice(0, -1).join('/'), parts[parts.length - 1]!);
        if (named !== path) {
          path = named;
          expected = null;
        }
      }
      if (path === undefined) throw new Error('publish needs a name the first time');
      const report = session.report();
      const sha = commitDesign(
        state,
        path,
        session.text(),
        expected,
        message ?? `${expected === null ? 'Add' : 'Save'} ${path.slice('designs/'.length)} (by command)`,
      );
      writeState({ library: state.library, path, sha });
      console.log(`published ${path}`);
      printReport(report);
      return;
    }
    default:
      throw new Error(`No command "${command}"\n\n${HELP}`);
  }
}

main(process.argv.slice(2)).catch((thrown: unknown) => {
  console.error(thrown instanceof Error ? thrown.message : String(thrown));
  process.exitCode = 1;
});
