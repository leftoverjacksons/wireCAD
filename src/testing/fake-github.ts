/**
 * A stand-in for the part of GitHub's REST API the design library uses: one
 * repository, its default branch, blobs, trees, commits and the contents
 * endpoint, all in memory.
 *
 * It answers as GitHub does where that matters to the library: a ref move
 * that is not a fast-forward is refused with 422, an empty repository
 * answers 409, a private repository the token cannot see answers 404 as if
 * it were not there, and a wrong token answers 401.
 *
 * Shared by the unit tests (through `fetch`) and the browser suite (through
 * Playwright's request interception), so it imports nothing and uses only
 * syntax Node can strip the types from.
 */
import { createHash } from 'node:crypto';

interface Commit {
  sha: string;
  tree: string;
  parents: string[];
  message: string;
  date: string;
}

export interface FakeReply {
  status: number;
  body: string;
  contentType: string;
}

export class FakeGitHub {
  readonly blobs = new Map<string, Uint8Array>();
  /** A tree is a flat map of path to blob. */
  readonly trees = new Map<string, Map<string, string>>();
  readonly commits = new Map<string, Commit>();
  head: string | null = null;
  /** Every request, as `METHOD path`, for a test to read. */
  readonly log: string[] = [];
  private clock = Date.parse('2026-01-01T00:00:00Z');

  readonly owner: string;
  readonly repo: string;
  readonly token: string;
  readonly branch: string;

  // Fields written out rather than declared in the parameters: Node strips
  // types from this file for the browser suite, and cannot strip those.
  constructor(owner = 'owner', repo = 'library', token = 'token', branch = 'main') {
    this.owner = owner;
    this.repo = repo;
    this.token = token;
    this.branch = branch;
  }

  /** A commit made from somewhere else — another machine — straight onto the branch. */
  writeDirect(path: string, content: string | null, message = `Change ${path}`): string {
    const files = new Map(this.head === null ? [] : this.trees.get(this.commits.get(this.head)!.tree)!);
    if (content === null) files.delete(path);
    else files.set(path, this.putBlob(new TextEncoder().encode(content)));
    return this.makeCommit(message, this.putTree(files), this.head === null ? [] : [this.head], true);
  }

  /** The files on the branch, as text, for a test to read. */
  filesText(): Map<string, string> {
    const out = new Map<string, string>();
    if (this.head === null) return out;
    for (const [path, sha] of this.trees.get(this.commits.get(this.head)!.tree)!) {
      out.set(path, new TextDecoder().decode(this.blobs.get(sha)!));
    }
    return out;
  }

  /** A `fetch` to hand the library in a unit test. */
  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? init.body : null;
    const reply = this.handle(init?.method ?? 'GET', input, headers.get('authorization'), headers.get('accept'), body);
    return new Response(reply.status === 204 ? null : reply.body, {
      status: reply.status,
      headers: { 'Content-Type': reply.contentType },
    });
  };

  handle(method: string, url: string, authorization: string | null, accept: string | null, body: string | null): FakeReply {
    const parsed = new URL(url);
    const path = decodeURI(parsed.pathname);
    this.log.push(`${method} ${parsed.pathname}${parsed.search}`);

    if (authorization !== `Bearer ${this.token}`) return json(401, { message: 'Bad credentials' });
    const base = `/repos/${this.owner}/${this.repo}`;
    if (path !== base && !path.startsWith(`${base}/`)) return json(404, { message: 'Not Found' });
    const rest = path.slice(base.length);
    const input = body === null ? {} : (JSON.parse(body) as Record<string, unknown>);

    if (method === 'GET' && rest === '') {
      return json(200, { default_branch: this.branch, private: true, permissions: { push: true } });
    }

    if (method === 'GET' && rest === `/git/ref/heads/${this.branch}`) {
      if (this.head === null) return json(409, { message: 'Git Repository is empty.' });
      return json(200, { ref: `refs/heads/${this.branch}`, object: { sha: this.head, type: 'commit' } });
    }

    let match = /^\/git\/commits\/([0-9a-f]+)$/.exec(rest);
    if (method === 'GET' && match !== null) {
      const commit = this.commits.get(match[1]!);
      if (commit === undefined) return json(404, { message: 'Not Found' });
      return json(200, { sha: commit.sha, tree: { sha: commit.tree }, parents: commit.parents.map((sha) => ({ sha })), message: commit.message });
    }

    match = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest);
    if (method === 'GET' && match !== null) {
      const tree = this.trees.get(match[1]!);
      if (tree === undefined) return json(404, { message: 'Not Found' });
      const entries: { path: string; type: string; sha: string; mode: string }[] = [];
      const dirs = new Set<string>();
      for (const [file, sha] of tree) {
        const parts = file.split('/');
        for (let depth = 1; depth < parts.length; depth++) dirs.add(parts.slice(0, depth).join('/'));
        entries.push({ path: file, type: 'blob', sha, mode: '100644' });
      }
      for (const dir of dirs) entries.push({ path: dir, type: 'tree', sha: hash(`tree:${dir}`), mode: '040000' });
      return json(200, { sha: match[1], tree: entries, truncated: false });
    }

    match = /^\/git\/blobs\/([0-9a-f]+)$/.exec(rest);
    if (method === 'GET' && match !== null) {
      const blob = this.blobs.get(match[1]!);
      if (blob === undefined) return json(404, { message: 'Not Found' });
      return json(200, { sha: match[1], content: Buffer.from(blob).toString('base64'), encoding: 'base64', size: blob.length });
    }

    if (this.head === null && method === 'POST' && rest.startsWith('/git/')) {
      return json(409, { message: 'Git Repository is empty.' });
    }

    if (method === 'POST' && rest === '/git/blobs') {
      const content = String(input.content ?? '');
      const bytes = input.encoding === 'base64' ? new Uint8Array(Buffer.from(content, 'base64')) : new TextEncoder().encode(content);
      return json(201, { sha: this.putBlob(bytes) });
    }

    if (method === 'POST' && rest === '/git/trees') {
      const baseTree = typeof input.base_tree === 'string' ? this.trees.get(input.base_tree) : undefined;
      const files = new Map(baseTree ?? []);
      for (const entry of input.tree as { path: string; sha: string | null }[]) {
        if (entry.sha === null) {
          files.delete(entry.path);
          continue;
        }
        if (!this.blobs.has(entry.sha)) return json(422, { message: `Tree entry ${entry.path} names no blob` });
        files.set(entry.path, entry.sha);
      }
      return json(201, { sha: this.putTree(files) });
    }

    if (method === 'POST' && rest === '/git/commits') {
      const tree = String(input.tree);
      if (!this.trees.has(tree)) return json(422, { message: 'Tree not found' });
      return json(201, { sha: this.makeCommit(String(input.message), tree, input.parents as string[], false) });
    }

    if (method === 'PATCH' && rest === `/git/refs/heads/${this.branch}`) {
      const sha = String(input.sha);
      if (!this.commits.has(sha)) return json(422, { message: 'Object does not exist' });
      if (input.force !== true && this.head !== null && !this.descends(sha, this.head)) {
        return json(422, { message: 'Update is not a fast forward' });
      }
      this.head = sha;
      return json(200, { object: { sha } });
    }

    match = /^\/contents\/(.+)$/.exec(rest);
    if (method === 'PUT' && match !== null) {
      const files = new Map(this.head === null ? [] : this.trees.get(this.commits.get(this.head)!.tree)!);
      files.set(match[1]!, this.putBlob(new Uint8Array(Buffer.from(String(input.content), 'base64'))));
      const sha = this.makeCommit(String(input.message), this.putTree(files), this.head === null ? [] : [this.head], true);
      return json(201, { commit: { sha } });
    }

    if (method === 'GET' && match !== null) {
      const ref = parsed.searchParams.get('ref') ?? this.head;
      const commit = ref === null ? undefined : this.commits.get(ref);
      const blob = commit === undefined ? undefined : this.trees.get(commit.tree)!.get(match[1]!);
      if (blob === undefined) return json(404, { message: 'Not Found' });
      const bytes = this.blobs.get(blob)!;
      if (accept?.includes('raw') === true) {
        return { status: 200, body: new TextDecoder().decode(bytes), contentType: 'text/plain' };
      }
      return json(200, { content: Buffer.from(bytes).toString('base64'), encoding: 'base64', sha: blob });
    }

    if (method === 'GET' && rest === '/commits') {
      const file = parsed.searchParams.get('path');
      const out: unknown[] = [];
      // First parents, newest first: every commit here has at most one.
      const start = parsed.searchParams.get('sha');
      const from = start === null || start === this.branch ? this.head : start;
      for (let sha = from; sha !== null; ) {
        const commit = this.commits.get(sha)!;
        const parent = commit.parents[0] ?? null;
        const mine = this.trees.get(commit.tree)!.get(file ?? '') ?? null;
        const before = parent === null ? null : (this.trees.get(this.commits.get(parent)!.tree)!.get(file ?? '') ?? null);
        if (file === null || mine !== before) {
          out.push({ sha, commit: { message: commit.message, author: { date: commit.date } } });
        }
        sha = parent;
      }
      return json(200, out);
    }

    return json(404, { message: `The stand-in GitHub does not know ${method} ${rest}` });
  }

  private putBlob(bytes: Uint8Array): string {
    const sha = hash(`blob:${Buffer.from(bytes).toString('base64')}`);
    this.blobs.set(sha, bytes);
    return sha;
  }

  private putTree(files: Map<string, string>): string {
    const sha = hash(`tree:${[...files].sort().map(([path, blob]) => `${path}=${blob}`).join('\n')}`);
    this.trees.set(sha, files);
    return sha;
  }

  private makeCommit(message: string, tree: string, parents: string[], moveHead: boolean): string {
    this.clock += 60_000;
    const date = new Date(this.clock).toISOString();
    const sha = hash(`commit:${tree}:${parents.join(',')}:${message}:${date}`);
    this.commits.set(sha, { sha, tree, parents, message, date });
    if (moveHead) this.head = sha;
    return sha;
  }

  private descends(sha: string, ancestor: string): boolean {
    for (let at: string | undefined = sha; at !== undefined; at = this.commits.get(at)?.parents[0]) {
      if (at === ancestor) return true;
    }
    return false;
  }
}

function json(status: number, value: unknown): FakeReply {
  return { status, body: JSON.stringify(value), contentType: 'application/json' };
}

function hash(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}
