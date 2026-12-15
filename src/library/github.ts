/**
 * A design library kept in a GitHub repository, spoken to through GitHub's
 * REST API straight from the page: the hosted copy has no server.
 *
 * Why GitHub, and what it costs, is in `docs/product-structure.md` (piece
 * 13). The parts that shape this file:
 *
 * - **A save is one commit, however many files.** A design and its thumbnail
 *   go in through the Git Data API (blobs, a tree, a commit, then the branch
 *   moved), so a save is never half written.
 * - **A stale save is refused.** Before committing, every file the save
 *   replaces is checked against the version it was opened at. A design changed
 *   on another machine since is not written over; the caller is told, by
 *   `StaleError`, and decides.
 * - **Moving the branch is not forced.** Someone else committing between the
 *   check and the move makes the move fail, and the whole save is tried again
 *   from the check, so the check is never against a branch that has moved.
 * - **Blobs are named by their content**, so whatever has been read once is
 *   cached by its hash and never asked for again.
 *
 * Every request goes through `fetch`, given in the constructor, so the tests
 * can put a stand-in GitHub behind it (`src/testing/fake-github.ts`).
 */

export interface LibrarySettings {
  owner: string;
  repo: string;
  /** A fine-grained token limited to this repository, with Contents: read and write. */
  token: string;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The repository as it stands at one commit: every file, by path, with its blob's hash. */
export interface Snapshot {
  /** The commit; null while the repository has none. */
  head: string | null;
  files: Map<string, string>;
}

/** One change in a save: new content for a path, or null to take the path away. */
export interface Change {
  path: string;
  content: string | Uint8Array | null;
}

export interface Version {
  commit: string;
  message: string;
  date: string;
}

/** A file changed elsewhere since it was read; saving would lose that change. */
export class StaleError extends Error {
  constructor(readonly path: string) {
    super(`${path} was changed elsewhere since it was opened`);
    this.name = 'StaleError';
  }
}

/** GitHub said no; `status` says how. */
export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

const API = 'https://api.github.com';

/** Tries at moving the branch before giving up on others committing at the same moment. */
const ATTEMPTS = 4;

export class GitHubLibrary {
  private branchName: string | null = null;
  private readonly blobs = new Map<string, Uint8Array>();

  constructor(
    readonly settings: LibrarySettings,
    private readonly fetchFn: Fetch = (input, init) => fetch(input, init),
  ) {}

  /**
   * The repository's default branch, and proof that the token can see it and
   * write to it. Asked once; every other call follows that branch.
   */
  async connect(): Promise<string> {
    if (this.branchName !== null) return this.branchName;
    const repo = await this.json<{ default_branch?: string; permissions?: { push?: boolean } }>(
      'GET',
      this.repoPath(''),
    );
    if (repo.permissions !== undefined && repo.permissions.push === false) {
      throw new GitHubError(403, 'The token can read this repository but not write to it');
    }
    this.branchName = repo.default_branch ?? 'main';
    return this.branchName;
  }

  /** Every file in the repository as the branch now stands. */
  async snapshot(): Promise<Snapshot> {
    const branch = await this.connect();
    const head = await this.headOf(branch);
    if (head === null) return { head: null, files: new Map() };
    const commit = await this.json<{ tree: { sha: string } }>('GET', this.repoPath(`/git/commits/${head}`));
    const tree = await this.json<{ tree: { path: string; type: string; sha: string }[]; truncated?: boolean }>(
      'GET',
      this.repoPath(`/git/trees/${commit.tree.sha}?recursive=1`),
    );
    if (tree.truncated === true) {
      throw new GitHubError(413, 'The library has too many files to list in one go');
    }
    const files = new Map<string, string>();
    for (const entry of tree.tree) if (entry.type === 'blob') files.set(entry.path, entry.sha);
    return { head, files };
  }

  /** A file's bytes, by the hash a snapshot gave for it. */
  async blob(sha: string): Promise<Uint8Array> {
    const cached = this.blobs.get(sha);
    if (cached !== undefined) return cached;
    const blob = await this.json<{ content: string; encoding: string }>('GET', this.repoPath(`/git/blobs/${sha}`));
    const bytes =
      blob.encoding === 'base64' ? fromBase64(blob.content) : new TextEncoder().encode(blob.content);
    this.blobs.set(sha, bytes);
    return bytes;
  }

  async text(sha: string): Promise<string> {
    return new TextDecoder().decode(await this.blob(sha));
  }

  /**
   * Writes the changes as one commit, unless a file they replace is no longer
   * the version `expected` names for it (null: the path must not exist yet).
   * Paths left out of `expected` are written whatever they hold.
   *
   * Returns the new snapshot, so the caller knows the hash each file now has
   * and can say which version it is holding.
   */
  async commit(message: string, changes: readonly Change[], expected: ReadonlyMap<string, string | null>): Promise<Snapshot> {
    const branch = await this.connect();
    for (let attempt = 1; ; attempt++) {
      let before = await this.snapshot();
      for (const [path, sha] of expected) {
        if ((before.files.get(path) ?? null) !== sha) throw new StaleError(path);
      }
      // An empty repository has no branch to build a commit on, and the Git
      // Data API refuses it outright; the contents API can make the first one.
      if (before.head === null) {
        await this.json('PUT', this.repoPath('/contents/README.md'), {
          message: 'Start the wireCAD library',
          content: toBase64(new TextEncoder().encode('# wireCAD library\n\nDesigns saved from wireCAD.\n')),
          branch,
        });
        before = await this.snapshot();
      }

      const tree: { path: string; mode: string; type: string; sha: string | null }[] = [];
      for (const change of changes) {
        if (change.content === null) {
          if (before.files.has(change.path)) tree.push({ path: change.path, mode: '100644', type: 'blob', sha: null });
          continue;
        }
        const bytes = typeof change.content === 'string' ? new TextEncoder().encode(change.content) : change.content;
        const blob = await this.json<{ sha: string }>('POST', this.repoPath('/git/blobs'), {
          content: toBase64(bytes),
          encoding: 'base64',
        });
        this.blobs.set(blob.sha, bytes);
        tree.push({ path: change.path, mode: '100644', type: 'blob', sha: blob.sha });
      }

      const parent = await this.json<{ tree: { sha: string } }>('GET', this.repoPath(`/git/commits/${before.head}`));
      const newTree = await this.json<{ sha: string }>('POST', this.repoPath('/git/trees'), {
        base_tree: parent.tree.sha,
        tree,
      });
      const commit = await this.json<{ sha: string }>('POST', this.repoPath('/git/commits'), {
        message,
        tree: newTree.sha,
        parents: [before.head],
      });
      try {
        await this.json('PATCH', this.repoPath(`/git/refs/heads/${encodePath(branch)}`), {
          sha: commit.sha,
          force: false,
        });
      } catch (thrown) {
        // Someone moved the branch since the check: check again against where
        // it is now, and build on that.
        if (thrown instanceof GitHubError && thrown.status === 422 && attempt < ATTEMPTS) continue;
        throw thrown;
      }
      return this.snapshot();
    }
  }

  /** The commits that changed a file, newest first, from `start` (the branch by default) back. */
  async history(path: string, start?: string): Promise<Version[]> {
    const from = start ?? (await this.connect());
    const commits = await this.json<
      { sha: string; commit: { message: string; author?: { date?: string }; committer?: { date?: string } } }[]
    >('GET', this.repoPath(`/commits?sha=${encodeURIComponent(from)}&path=${encodeURIComponent(path)}&per_page=100`));
    return commits.map((entry) => ({
      commit: entry.sha,
      message: entry.commit.message,
      date: entry.commit.author?.date ?? entry.commit.committer?.date ?? '',
    }));
  }

  /** The commit a commit was made on top of, or null for the first. */
  async parentOf(commit: string): Promise<string | null> {
    const found = await this.json<{ parents: { sha: string }[] }>('GET', this.repoPath(`/git/commits/${commit}`));
    return found.parents[0]?.sha ?? null;
  }

  /** A file as it was at a commit. */
  async textAt(path: string, commit: string): Promise<string> {
    const response = await this.request(
      'GET',
      this.repoPath(`/contents/${encodePath(path)}?ref=${encodeURIComponent(commit)}`),
      undefined,
      'application/vnd.github.raw+json',
    );
    return response.text();
  }

  /** The commit the branch is at, in one request once connected: what a follower polls. */
  async head(): Promise<string | null> {
    return this.headOf(await this.connect());
  }

  private async headOf(branch: string): Promise<string | null> {
    try {
      const ref = await this.json<{ object: { sha: string } }>(
        'GET',
        this.repoPath(`/git/ref/heads/${encodePath(branch)}`),
      );
      return ref.object.sha;
    } catch (thrown) {
      // 409: the repository is empty. 404: the branch has no commit yet.
      if (thrown instanceof GitHubError && (thrown.status === 409 || thrown.status === 404)) return null;
      throw thrown;
    }
  }

  private repoPath(rest: string): string {
    const { owner, repo } = this.settings;
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}${rest}`;
  }

  private async json<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.request(method, path, body, 'application/vnd.github+json');
    const text = await response.text();
    return (text === '' ? {} : JSON.parse(text)) as T;
  }

  private async request(method: string, path: string, body: unknown, accept: string): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchFn(`${API}${path}`, {
        method,
        headers: {
          Accept: accept,
          Authorization: `Bearer ${this.settings.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        cache: 'no-store',
      });
    } catch {
      throw new GitHubError(0, 'GitHub could not be reached — check the connection');
    }
    if (response.ok) return response;

    let detail = '';
    try {
      detail = ((await response.json()) as { message?: string }).message ?? '';
    } catch {
      // No body worth reading.
    }
    throw new GitHubError(response.status, explain(response.status, detail, this.settings));
  }
}

/** GitHub's refusals, put as what to do about them. */
function explain(status: number, detail: string, settings: LibrarySettings): string {
  const where = `${settings.owner}/${settings.repo}`;
  if (status === 401) return 'GitHub did not accept the token — it may have expired or been mistyped';
  if (status === 403) return `The token may not do that in ${where}${detail === '' ? '' : `: ${detail}`}`;
  // A private repository the token cannot see answers exactly as one that does not exist.
  if (status === 404) return `${where} was not found, or the token cannot see it`;
  return `GitHub answered ${status}${detail === '' ? '' : `: ${detail}`}`;
}

/** A path for a URL: each part escaped, the slashes kept. */
function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
