import { describe, expect, it } from 'vitest';
import { FakeGitHub } from '../testing/fake-github.js';
import { GitHubError, GitHubLibrary, StaleError } from './github.js';
import { DesignLibrary, allFolders, designPath, nameRefusal, planMove, viewFolder } from './library.js';

function setup(): { github: FakeGitHub; library: DesignLibrary } {
  const github = new FakeGitHub();
  const store = new GitHubLibrary({ owner: github.owner, repo: github.repo, token: github.token }, github.fetch);
  return { github, library: new DesignLibrary(store) };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

describe('the library on GitHub', () => {
  it('saves a design and its thumbnail as one commit, starting an empty repository', async () => {
    const { github, library } = setup();
    await library.save(designPath('', 'Bracket'), '{"a":1}', PNG, null);
    const files = github.filesText();
    expect(files.get('designs/Bracket.json')).toBe('{"a":1}');
    expect(files.has('designs/Bracket.png')).toBe(true);
    // The repository's first commit, then the save itself: two, not three.
    expect(github.commits.size).toBe(2);
  });

  it('saves over the version it was opened at, as a new version', async () => {
    const { library } = setup();
    const path = designPath('', 'Bracket');
    const first = await library.save(path, 'one', null, null);
    const second = await library.save(path, 'two', null, first);
    expect(second).not.toBe(first);
    expect(await library.read(second)).toBe('two');
    const versions = await library.versions(path);
    expect(versions.map((version) => version.message)).toEqual(['Save Bracket.json', 'Add Bracket.json']);
    expect(await library.readVersion(path, versions[1]!.commit)).toBe('one');
  });

  it('refuses to save over a change made elsewhere since it was opened', async () => {
    const { github, library } = setup();
    const path = designPath('', 'Bracket');
    const opened = await library.save(path, 'mine', null, null);
    github.writeDirect(path, 'theirs', 'Saved on the laptop');
    await expect(library.save(path, 'mine again', null, opened)).rejects.toBeInstanceOf(StaleError);
    expect(github.filesText().get(path)).toBe('theirs');
  });

  it('refuses to add a design where one of that name already is', async () => {
    const { github, library } = setup();
    github.writeDirect('designs/Bracket.json', 'theirs');
    await expect(library.save('designs/Bracket.json', 'mine', null, null)).rejects.toBeInstanceOf(StaleError);
  });

  it('builds on a commit made to another file at the same moment, rather than losing it', async () => {
    const { github, library } = setup();
    const path = designPath('', 'Bracket');
    const opened = await library.save(path, 'one', null, null);
    // Someone commits to another file between the check and the branch moving:
    // the first move is refused, and the save is made again on top of theirs.
    const realFetch = github.fetch;
    let raced = false;
    const store = new GitHubLibrary({ owner: 'owner', repo: 'library', token: 'token' }, async (input, init) => {
      if (!raced && init?.method === 'PATCH') {
        raced = true;
        github.writeDirect('designs/Other.json', 'other');
      }
      return realFetch(input, init);
    });
    await new DesignLibrary(store).save(path, 'two', null, opened);
    const files = github.filesText();
    expect(files.get(path)).toBe('two');
    expect(files.get('designs/Other.json')).toBe('other');
  });

  it('moves a design with its thumbnail, and a folder with all in it', async () => {
    const { github, library } = setup();
    await library.save(designPath('Parts', 'Bracket'), 'b', PNG, null);
    await library.save(designPath('Parts/Small', 'Pin'), 'p', null, null);
    await library.move('designs/Parts/Bracket.json', 'designs/Bracket.json');
    expect([...github.filesText().keys()].filter((path) => path.startsWith('designs/')).sort()).toEqual([
      'designs/Bracket.json',
      'designs/Bracket.png',
      'designs/Parts/Small/Pin.json',
    ]);
    await library.move('designs/Parts', 'designs/Old parts');
    expect(github.filesText().get('designs/Old parts/Small/Pin.json')).toBe('p');
    expect(github.filesText().has('designs/Parts/Small/Pin.json')).toBe(false);
  });

  it('keeps a design’s versions when it is moved, each readable where it was then', async () => {
    const { library } = setup();
    const first = await library.save(designPath('', 'Bracket'), 'one', null, null);
    await library.save(designPath('', 'Bracket'), 'two', null, first);
    await library.move('designs/Bracket.json', 'designs/Parts/Bracket.json');
    const moved = library.snapshot!.files.get('designs/Parts/Bracket.json')!;
    await library.save('designs/Parts/Bracket.json', 'three', null, moved);
    await library.move('designs/Parts', 'designs/Old');
    const versions = await library.versions('designs/Old/Bracket.json');
    // Three saves; the two moves are not versions of their own.
    expect(versions.map((version) => version.path)).toEqual([
      'designs/Parts/Bracket.json',
      'designs/Bracket.json',
      'designs/Bracket.json',
    ]);
    expect(await library.readVersion(versions[2]!.path, versions[2]!.commit)).toBe('one');
    expect(await library.readVersion(versions[0]!.path, versions[0]!.commit)).toBe('three');
  });

  it('will not move onto something already there', async () => {
    const { library } = setup();
    await library.save(designPath('', 'A'), 'a', null, null);
    await library.save(designPath('', 'B'), 'b', null, null);
    await expect(library.move('designs/A.json', 'designs/B.json')).rejects.toThrow('already there');
  });

  it('deletes a design, and the folder it leaves empty stays a folder', async () => {
    const { github, library } = setup();
    await library.save(designPath('Parts', 'Bracket'), 'b', PNG, null);
    await library.remove('designs/Parts/Bracket.json');
    const files = github.filesText();
    expect(files.has('designs/Parts/Bracket.json')).toBe(false);
    expect(files.has('designs/Parts/Bracket.png')).toBe(false);
    expect(files.has('designs/Parts/.keep')).toBe(true);
    expect(viewFolder(new Map([...files].map(([path]) => [path, 'x'])), '').folders).toEqual(['Parts']);
  });

  it('makes an empty folder that lists as one', async () => {
    const { library } = setup();
    const snapshot = await library.createFolder('Fixtures');
    expect(viewFolder(snapshot.files, '').folders).toEqual(['Fixtures']);
    expect(viewFolder(snapshot.files, 'Fixtures')).toEqual({ folders: [], designs: [] });
  });

  it('says plainly when the token is wrong, or cannot see the repository', async () => {
    const github = new FakeGitHub();
    const wrong = new GitHubLibrary({ owner: 'owner', repo: 'library', token: 'nope' }, github.fetch);
    await expect(wrong.connect()).rejects.toThrow('did not accept the token');
    const elsewhere = new GitHubLibrary({ owner: 'owner', repo: 'other', token: 'token' }, github.fetch);
    const refusal = await elsewhere.connect().catch((thrown: unknown) => thrown);
    expect(refusal).toBeInstanceOf(GitHubError);
    expect((refusal as GitHubError).message).toContain('not found, or the token cannot see it');
  });

  it('reads a blob once, however often it is asked for', async () => {
    const { github, library } = setup();
    const sha = await library.save(designPath('', 'A'), 'a', null, null);
    await library.read(sha);
    await library.read(sha);
    expect(github.log.filter((line) => line.includes(`/git/blobs/${sha}`))).toHaveLength(0);
  });
});

describe('folders, as the panel lists them', () => {
  const files = new Map([
    ['README.md', 'r'],
    ['designs/Bracket.json', '1'],
    ['designs/Bracket.png', '2'],
    ['designs/Parts/Pin.json', '3'],
    ['designs/Parts/Small/.keep', '4'],
    ['designs/notes.txt', '5'],
  ]);

  it('shows what is directly in a folder: folders by name, designs with their thumbnails', () => {
    expect(viewFolder(files, '')).toEqual({
      folders: ['Parts'],
      designs: [{ path: 'designs/Bracket.json', name: 'Bracket', sha: '1', thumbnail: '2' }],
    });
    expect(viewFolder(files, 'Parts')).toEqual({
      folders: ['Small'],
      designs: [{ path: 'designs/Parts/Pin.json', name: 'Pin', sha: '3', thumbnail: null }],
    });
  });

  it('lists every folder, the top included, to move things into', () => {
    expect(allFolders(files)).toEqual(['', 'Parts', 'Parts/Small']);
  });

  it('plans a folder move as every file in it, each checked to be as it was', () => {
    const plan = planMove(files, 'designs/Parts', 'designs/Old');
    expect(plan.moves).toEqual([
      ['designs/Parts/Pin.json', 'designs/Old/Pin.json'],
      ['designs/Parts/Small/.keep', 'designs/Old/Small/.keep'],
    ]);
    expect(plan.expected.get('designs/Parts/Pin.json')).toBe('3');
    expect(plan.expected.get('designs/Old/Pin.json')).toBeNull();
  });

  it('refuses names that would make folders, hide the file, or not survive Windows', () => {
    expect(nameRefusal('Bracket v2')).toBeNull();
    expect(nameRefusal('a/b')).not.toBeNull();
    expect(nameRefusal('.hidden')).not.toBeNull();
    expect(nameRefusal('what?')).not.toBeNull();
    expect(nameRefusal(' padded')).not.toBeNull();
    expect(nameRefusal('')).not.toBeNull();
  });
});
