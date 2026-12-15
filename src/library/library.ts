import { GitHubLibrary, type Change, type Snapshot, type Version } from './github.js';

/** A version of a design, with the path it had then: a design keeps its history when moved. */
export interface DesignVersion extends Version {
  path: string;
}

/**
 * A line a move's commit carries for each file it moved. GitHub's history of a
 * file stops where it was moved; these let the versions of a design be followed
 * back past each move to where it was saved before.
 */
const MOVED = 'wirecad-moved:';

export function movesIn(message: string): [string, string][] {
  const moves: [string, string][] = [];
  for (const line of message.split('\n')) {
    if (!line.startsWith(MOVED)) continue;
    const [from, to] = line.slice(MOVED.length).split(' -> ').map((part) => part.trim());
    if (from !== undefined && to !== undefined) moves.push([from, to]);
  }
  return moves;
}

/**
 * Designs and folders, laid over the files of a repository.
 *
 * A design is `designs/<folders>/<name>.json`, with its thumbnail beside it as
 * `<name>.png`. A folder is a directory under `designs/`; git keeps no empty
 * directories, so a folder made empty holds a `.keep`. Plain files, so the
 * library reads sensibly on GitHub itself and outlives any one way of
 * browsing it.
 */

export const ROOT = 'designs';
const DESIGN = '.json';
const THUMBNAIL = '.png';
const KEEP = '.keep';

export interface DesignEntry {
  /** The design file's path in the repository. */
  path: string;
  name: string;
  /** The design file's blob: which version of it this is. */
  sha: string;
  /** The thumbnail's blob, if it has one. */
  thumbnail: string | null;
}

export interface FolderView {
  /** Folders directly inside, by name. */
  folders: string[];
  designs: DesignEntry[];
}

/** `designs/A/B`, for the folder at `A/B` ('' is the top). */
export function folderPath(folder: string): string {
  return folder === '' ? ROOT : `${ROOT}/${folder}`;
}

export function designPath(folder: string, name: string): string {
  return `${folderPath(folder)}/${name}${DESIGN}`;
}

export function thumbnailOf(path: string): string {
  return path.slice(0, -DESIGN.length) + THUMBNAIL;
}

/** The name a design file goes by: its file name, less `.json`. */
export function nameOf(path: string): string {
  const file = path.slice(path.lastIndexOf('/') + 1);
  return file.endsWith(DESIGN) ? file.slice(0, -DESIGN.length) : file;
}

/** The folder a design is in, as `A/B` under `designs/`. */
export function folderOf(path: string): string {
  const dir = path.slice(0, path.lastIndexOf('/'));
  return dir === ROOT ? '' : dir.slice(ROOT.length + 1);
}

export function isDesign(path: string): boolean {
  return path.startsWith(`${ROOT}/`) && path.endsWith(DESIGN);
}

/**
 * Why a name cannot be a design's or a folder's, or null if it can. Slashes
 * would make folders, a leading dot would hide it, and the rest are refused by
 * Windows, where a library is likely to be cloned.
 */
export function nameRefusal(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Give it a name';
  if (trimmed !== name) return 'A name cannot start or end with a space';
  if (/[\\/:*?"<>|]/.test(name)) return 'A name cannot contain \\ / : * ? " < > |';
  if (name.startsWith('.')) return 'A name cannot start with a dot';
  if (name.length > 120) return 'That name is too long';
  return null;
}

/** What one folder holds: the folders and designs directly in it, by name. */
export function viewFolder(files: ReadonlyMap<string, string>, folder: string): FolderView {
  const prefix = `${folderPath(folder)}/`;
  const folders = new Set<string>();
  const designs: DesignEntry[] = [];
  for (const [path, sha] of files) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash >= 0) {
      folders.add(rest.slice(0, slash));
      continue;
    }
    if (!rest.endsWith(DESIGN)) continue;
    designs.push({ path, name: nameOf(path), sha, thumbnail: files.get(thumbnailOf(path)) ?? null });
  }
  const order = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  return {
    folders: [...folders].sort(order),
    designs: designs.sort((a, b) => order(a.name, b.name)),
  };
}

/** Every folder in the library, as `A/B`, for a list to move things into. */
export function allFolders(files: ReadonlyMap<string, string>): string[] {
  const folders = new Set<string>(['']);
  for (const path of files.keys()) {
    if (!path.startsWith(`${ROOT}/`)) continue;
    const parts = path.slice(ROOT.length + 1).split('/');
    for (let depth = 1; depth < parts.length; depth++) folders.add(parts.slice(0, depth).join('/'));
  }
  return [...folders].sort();
}

/**
 * The files to change to move a design or a whole folder, and what each was
 * when the move was planned, so that a move made over someone else's change
 * is refused rather than losing it.
 */
export function planMove(
  files: ReadonlyMap<string, string>,
  from: string,
  to: string,
): { changes: Change[]; expected: Map<string, string | null>; moves: [string, string][] } {
  const moves: [string, string][] = [];
  if (isDesign(from)) {
    moves.push([from, to]);
    const thumbnail = thumbnailOf(from);
    if (files.has(thumbnail)) moves.push([thumbnail, thumbnailOf(to)]);
  } else {
    // A folder: everything under it, wherever it is nested.
    const prefix = `${from}/`;
    for (const path of files.keys()) {
      if (path.startsWith(prefix)) moves.push([path, `${to}/${path.slice(prefix.length)}`]);
    }
  }
  const changes: Change[] = [];
  const expected = new Map<string, string | null>();
  for (const [source, target] of moves) {
    if (files.has(target)) throw new Error(`${target.slice(ROOT.length + 1)} is already there`);
    expected.set(source, files.get(source)!);
    expected.set(target, null);
    changes.push({ path: source, content: null });
  }
  return { changes, expected, moves };
}

/** The library as the dialogs see it: designs and folders, saved as commits. */
export class DesignLibrary {
  private latest: Snapshot | null = null;

  constructor(readonly store: GitHubLibrary) {}

  /** The library as last read, without asking GitHub again. */
  get snapshot(): Snapshot | null {
    return this.latest;
  }

  async refresh(): Promise<Snapshot> {
    this.latest = await this.store.snapshot();
    return this.latest;
  }

  /**
   * Saves a design as a new version. `expected` is the version it was opened
   * at, or null for a design that is new to the library; a design changed
   * elsewhere since is refused with `StaleError`.
   */
  async save(path: string, text: string, thumbnail: Uint8Array | null, expected: string | null): Promise<string> {
    const changes: Change[] = [{ path, content: text }];
    if (thumbnail !== null) changes.push({ path: thumbnailOf(path), content: thumbnail });
    const message = `${expected === null ? 'Add' : 'Save'} ${path.slice(ROOT.length + 1)}`;
    this.latest = await this.store.commit(message, changes, new Map([[path, expected]]));
    return this.latest.files.get(path)!;
  }

  /** Moves or renames a design or a folder, `from` and `to` being repository paths. */
  async move(from: string, to: string): Promise<Snapshot> {
    const files = (await this.refresh()).files;
    const { changes, expected, moves } = planMove(files, from, to);
    if (moves.length === 0) throw new Error('There is nothing there to move');
    // The bytes are already in the repository, but a tree entry pointing at an
    // existing blob is not something every client sends; writing the content
    // again costs a read of each and keeps the commit path single.
    for (const [source, target] of moves) {
      changes.push({ path: target, content: await this.store.blob(files.get(source)!) });
    }
    const what = isDesign(from) ? nameOf(from) : from.slice(ROOT.length + 1);
    const trail = moves.map(([source, target]) => `${MOVED} ${source} -> ${target}`).join('\n');
    const message = `Move ${what} to ${to.slice(ROOT.length + 1)}\n\n${trail}`;
    this.latest = await this.store.commit(message, changes, expected);
    return this.latest;
  }

  /** Deletes a design (with its thumbnail) or a folder and all in it. Its history stays in the repository. */
  async remove(path: string): Promise<Snapshot> {
    const files = (await this.refresh()).files;
    const doomed = isDesign(path)
      ? [path, thumbnailOf(path)].filter((each) => files.has(each))
      : [...files.keys()].filter((each) => each.startsWith(`${path}/`));
    if (doomed.length === 0) throw new Error('There is nothing there to delete');
    const expected = new Map<string, string | null>(doomed.map((each) => [each, files.get(each)!]));
    const changes: Change[] = doomed.map((each) => ({ path: each, content: null }));
    // The folder it was in stays a folder, as it would in any file browser,
    // though git keeps no empty directory.
    const parent = path.slice(0, path.lastIndexOf('/'));
    const left = [...files.keys()].some((each) => each.startsWith(`${parent}/`) && !doomed.includes(each));
    if (parent !== ROOT && !left) changes.push({ path: `${parent}/${KEEP}`, content: '' });
    const message = `Delete ${path.slice(ROOT.length + 1)}`;
    this.latest = await this.store.commit(message, changes, expected);
    return this.latest;
  }

  async createFolder(folder: string): Promise<Snapshot> {
    const keep = `${folderPath(folder)}/${KEEP}`;
    this.latest = await this.store.commit(`Add folder ${folder}`, [{ path: keep, content: '' }], new Map([[keep, null]]));
    return this.latest;
  }

  async read(sha: string): Promise<string> {
    return this.store.text(sha);
  }

  async thumbnail(sha: string): Promise<Uint8Array> {
    return this.store.blob(sha);
  }

  /**
   * A design's versions, newest first, followed back through every move: the
   * commit that moved it is left out, since it holds what the version before
   * it held, under another name.
   */
  async versions(path: string): Promise<DesignVersion[]> {
    const versions: DesignVersion[] = [];
    let at = path;
    let start: string | undefined;
    // Bounded, should a trail of moves ever loop.
    for (let hop = 0; hop < 50; hop++) {
      const found = await this.store.history(at, start);
      const oldest = found[found.length - 1];
      const moved = oldest === undefined ? undefined : movesIn(oldest.message).find(([, to]) => to === at);
      if (oldest === undefined || moved === undefined) {
        versions.push(...found.map((version) => ({ ...version, path: at })));
        break;
      }
      versions.push(...found.slice(0, -1).map((version) => ({ ...version, path: at })));
      const parent = await this.store.parentOf(oldest.commit);
      if (parent === null) break;
      at = moved[0];
      start = parent;
    }
    return versions;
  }

  async readVersion(path: string, commit: string): Promise<string> {
    return this.store.textAt(path, commit);
  }
}
