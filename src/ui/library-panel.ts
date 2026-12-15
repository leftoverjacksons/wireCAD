import { GitHubLibrary, StaleError } from '../library/github.js';
import {
  DesignLibrary,
  ROOT,
  allFolders,
  designPath,
  folderOf,
  folderPath,
  isDesign,
  nameOf,
  nameRefusal,
  viewFolder,
  type DesignEntry,
  type DesignVersion,
} from '../library/library.js';
import { showMenu } from './menu.js';

/**
 * The library, browsed as Fusion's Data Panel is: folders and designs with
 * their pictures, opened with a click, saved where they came from.
 *
 * What the library is and why it lives in a GitHub repository is in
 * `src/library/`. This is only the panel over it, and the few things the app
 * has to answer for it: what the document is, what it looks like, and putting
 * one on screen. Everything it does to the library is a commit, so the
 * panel's answer to any mistake is the history, which it shows.
 */

/** Which design in which library the document on screen was opened from. */
export interface OpenDesign {
  /** `owner/repo`. */
  library: string;
  path: string;
  /** The design file's blob when opened or last saved: what a save expects to replace. */
  sha: string;
}

export interface LibraryHost {
  documentText(): string;
  thumbnail(): Promise<Uint8Array | null>;
  /** Puts a design on screen. Returns why it could not, or null. */
  load(text: string, design: OpenDesign | null, label: string): string | null;
  /** Whether the document has changes its library copy does not. */
  isDirty(): boolean;
  current(): OpenDesign | null;
  /** The open design is now this one, as saved with `savedText` if given. */
  setCurrent(design: OpenDesign | null, savedText?: string): void;
  setVersion(version: number | null): void;
  download(): void;
  openFromDisk(): void;
  status(text: string): void;
  /**
   * A newer version of the open design, saved elsewhere, put on screen in
   * place of the one shown: the camera stays, and it can be undone.
   */
  follow(text: string, design: OpenDesign): void;
}

interface Settings {
  owner: string;
  repo: string;
  token: string;
}

interface Recent {
  library: string;
  path: string;
  at: number;
}

const SETTINGS_KEY = 'wirecad.library.v1';
const RECENT_KEY = 'wirecad.library.recent.v1';
const RECENT_COUNT = 6;
/** How often the open design is looked for in the library, in milliseconds. */
const FOLLOW_MS = 4000;
const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

interface Ask {
  text: string;
  tone?: 'error' | 'warning';
  input?: { value: string; label: string };
  select?: { options: { value: string; label: string }[]; value: string; label: string };
  actions: { label: string; primary?: boolean; run: (value: string) => void | Promise<void> }[];
}

type Mode = { kind: 'browse' } | { kind: 'versions'; entry: DesignEntry; versions: DesignVersion[] | null };

export class LibraryPanel {
  readonly element: HTMLElement;
  private settings: Settings | null = readSettings();
  private library: DesignLibrary | null = null;
  private folder = '';
  private mode: Mode = { kind: 'browse' };
  private ask: Ask | null = null;
  private busy: string | null = null;
  private failure: string | null = null;
  private readonly pictures = new Map<string, string>();
  private closeMenu: (() => void) | null = null;

  constructor(
    container: HTMLElement,
    private readonly host: LibraryHost,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'library-panel';
    this.element.hidden = true;
    container.append(this.element);
    if (this.settings !== null) this.library = this.libraryFor(this.settings);

    // Following the open design: a version saved somewhere else — by a model
    // building it by command, or on another computer — appears here on its
    // own. One request a poll while nothing has changed, and none while the
    // page is hidden.
    window.setInterval(() => {
      if (document.visibilityState === 'visible') void this.checkForUpdate();
    }, FOLLOW_MS);

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || this.element.hidden) return;
      if (this.ask !== null) this.setAsk(null);
      else this.close();
    });
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  /** `owner/repo`, while connected. */
  get libraryName(): string | null {
    return this.settings === null ? null : `${this.settings.owner}/${this.settings.repo}`;
  }

  private followedHead: string | null = null;
  /** A newer version already reported as held back by unsaved changes, so it is said once. */
  private heldBack: string | null = null;
  private following = false;

  /**
   * Puts a newer version of the open design on screen, if the library has
   * one. Unsaved changes here are never overwritten: they are said to be in
   * the way instead, once for each version that arrives.
   */
  async checkForUpdate(): Promise<void> {
    const library = this.library;
    const current = this.host.current();
    if (library === null || current === null || current.library !== this.libraryName) return;
    if (this.following || this.busy !== null) return;
    this.following = true;
    try {
      const head = await library.store.head();
      if (head === null || head === this.followedHead) return;
      const snapshot = await library.refresh();
      this.followedHead = head;
      const sha = snapshot.files.get(current.path);
      // Gone or moved elsewhere: nothing to follow until it is opened again.
      if (sha === undefined || sha === current.sha) return;
      // The open design may have changed while the library was being read.
      const now = this.host.current();
      if (now === null || now.path !== current.path || now.sha !== current.sha) return;
      const name = nameOf(current.path);
      if (this.host.isDirty()) {
        if (this.heldBack !== sha) {
          this.heldBack = sha;
          this.host.status(
            `${name} has a newer version in the library, not shown because of your unsaved changes — save as a copy to keep them, or reopen ${name} to see it`,
          );
        }
        return;
      }
      const text = await library.read(sha);
      this.host.follow(text, { ...current, sha });
      this.host.status(`${name} updated from the library`);
      void this.countVersions(current.path);
      if (this.isOpen) this.render();
    } catch {
      // Following is a nicety: a failed poll is tried again at the next.
    } finally {
      this.following = false;
    }
  }

  open(): void {
    this.element.hidden = false;
    this.render();
    if (this.library !== null && this.library.snapshot === null) void this.reload();
  }

  close(): void {
    this.closeMenu?.();
    this.ask = null;
    this.element.hidden = true;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  /**
   * Saves the document where it came from, as a new version; or, when it came
   * from nowhere in this library, asks where to put it.
   */
  async save(): Promise<void> {
    const library = this.library;
    if (library === null) {
      this.open();
      this.setAsk({
        text: 'Connect a library to save into, or download the design as a file instead.',
        actions: [{ label: 'Download', run: () => this.host.download() }],
      });
      return;
    }
    const current = this.host.current();
    if (current === null || current.library !== this.libraryName) {
      this.saveAs();
      return;
    }
    await this.write(current.path, current.sha);
  }

  /** Asks for a name, in the folder being shown, and saves the document there. */
  saveAs(): void {
    this.open();
    const current = this.host.current();
    const suggestion = current === null ? 'Untitled' : `${nameOf(current.path)} copy`;
    this.setAsk({
      text: `Save in ${this.folderLabel(this.folder)} as`,
      input: { value: suggestion, label: 'Name' },
      actions: [
        { label: 'Save', primary: true, run: (name) => this.saveNamed(name) },
        { label: 'Cancel', run: () => this.setAsk(null) },
      ],
    });
  }

  // ------------------------------------------------------------- operations

  private async saveNamed(name: string): Promise<void> {
    const refusal = nameRefusal(name);
    if (refusal !== null) {
      this.setAsk({ ...this.ask!, text: refusal, tone: 'error', input: { value: name, label: 'Name' } });
      return;
    }
    const path = designPath(this.folder, name);
    const existing = this.library?.snapshot?.files.get(path) ?? null;
    if (existing === null) {
      this.setAsk(null);
      await this.write(path, null);
      return;
    }
    this.setAsk({
      text: `There is already a design called ${name} here. Replace it? Its versions stay in the history.`,
      tone: 'warning',
      actions: [
        { label: 'Replace', primary: true, run: () => this.write(path, existing) },
        { label: 'Cancel', run: () => this.setAsk(null) },
      ],
    });
  }

  /** Writes the document to `path`, over the version `expected` (null: a new design). */
  private async write(path: string, expected: string | null): Promise<void> {
    await this.run(`Saving ${nameOf(path)}…`, async (library) => {
      const text = this.host.documentText();
      const picture = await this.host.thumbnail();
      try {
        const sha = await library.save(path, text, picture, expected);
        this.setAsk(null);
        this.host.setCurrent({ library: this.libraryName!, path, sha }, text);
        this.remember(path);
        this.host.status(`saved ${nameOf(path)}`);
        void this.countVersions(path);
      } catch (thrown) {
        if (!(thrown instanceof StaleError)) throw thrown;
        this.open();
        this.setAsk({
          text:
            `${nameOf(path)} was changed somewhere else since you opened it — on another computer, ` +
            'or on GitHub. Saving now would throw that change away.',
          tone: 'warning',
          actions: [
            { label: 'Save as a copy…', primary: true, run: () => this.saveAs() },
            {
              label: 'Replace it with mine',
              run: async () => {
                const latest = (await library.refresh()).files.get(path) ?? null;
                await this.write(path, latest);
              },
            },
            { label: 'Cancel', run: () => this.setAsk(null) },
          ],
        });
      }
    });
  }

  private async openEntry(entry: DesignEntry, commit?: DesignVersion, number?: number): Promise<void> {
    if (this.host.isDirty() && !(await this.confirm('The design on screen has changes not saved to the library. Open this one instead?'))) {
      return;
    }
    await this.run(`Opening ${entry.name}…`, async (library) => {
      const text = commit === undefined ? await library.read(entry.sha) : await library.readVersion(commit.path, commit.commit);
      // An old version opens as a change to the newest: saving it makes it the
      // newest again, which is how it is restored.
      const design: OpenDesign = { library: this.libraryName!, path: entry.path, sha: entry.sha };
      const refusal = this.host.load(text, design, entry.name);
      if (refusal !== null) throw new Error(refusal);
      // Not what the library holds now, so it is unsaved until saved.
      if (commit !== undefined) this.host.setCurrent(design, '');
      this.remember(entry.path);
      // Opened from its versions, the panel comes back to the folder it is in,
      // not to a list of what was just chosen from.
      this.mode = { kind: 'browse' };
      this.close();
      if (commit !== undefined && number !== undefined) {
        this.host.setVersion(null);
        this.host.status(`opened version ${number} of ${entry.name} — saving makes it the newest version`);
      } else {
        this.host.status(`opened ${entry.name}`);
        void this.countVersions(entry.path);
      }
    });
  }

  private async countVersions(path: string): Promise<void> {
    try {
      const versions = await this.library!.versions(path);
      if (this.host.current()?.path === path) this.host.setVersion(versions.length);
    } catch {
      // The number is a nicety; the save it follows has already succeeded.
    }
  }

  private async move(from: string, to: string, what: string): Promise<void> {
    await this.run(`Moving ${what}…`, async (library) => {
      const snapshot = await library.move(from, to);
      this.follow(from, to, snapshot.files);
      this.setAsk(null);
    });
  }

  private async remove(path: string, what: string): Promise<void> {
    await this.run(`Deleting ${what}…`, async (library) => {
      await library.remove(path);
      const current = this.host.current();
      if (current !== null && (current.path === path || current.path.startsWith(`${path}/`))) {
        // Still on screen, still in the autosave; only no longer in the library.
        this.host.setCurrent(null);
        this.host.setVersion(null);
      }
      this.forget((recent) => recent.path === path || recent.path.startsWith(`${path}/`));
      this.setAsk(null);
    });
  }

  /** The open design, and the recent list, follow a design or folder that moved. */
  private follow(from: string, to: string, files: ReadonlyMap<string, string>): void {
    const moved = (path: string): string | null =>
      path === from ? to : path.startsWith(`${from}/`) ? `${to}/${path.slice(from.length + 1)}` : null;
    const current = this.host.current();
    const now = current === null ? null : moved(current.path);
    if (current !== null && now !== null) {
      this.host.setCurrent({ ...current, path: now, sha: files.get(now) ?? current.sha });
    }
    const recents = readRecents().map((recent) => {
      const path = recent.library === this.libraryName ? moved(recent.path) : null;
      return path === null ? recent : { ...recent, path };
    });
    writeRecents(recents);
  }

  private async reload(): Promise<void> {
    await this.run('Reading the library…', async (library) => {
      await library.refresh();
    });
  }

  /** Runs one thing against the library, with the panel saying so and showing any failure. */
  private async run(what: string, task: (library: DesignLibrary) => Promise<void>): Promise<void> {
    const library = this.library;
    if (library === null || this.busy !== null) return;
    this.busy = what;
    this.failure = null;
    this.render();
    try {
      await task(library);
    } catch (thrown) {
      this.failure = thrown instanceof Error ? thrown.message : String(thrown);
      if (!this.isOpen) this.host.status(this.failure);
    } finally {
      this.busy = null;
      this.render();
    }
  }

  private connect(settings: Settings): void {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Kept for this visit only; said below.
    }
    this.settings = settings;
    this.library = this.libraryFor(settings);
    this.folder = '';
    void this.reload();
  }

  private disconnect(): void {
    try {
      window.localStorage.removeItem(SETTINGS_KEY);
    } catch {
      // Nothing kept to forget.
    }
    this.settings = null;
    this.library = null;
    this.failure = null;
    this.setAsk(null);
  }

  private libraryFor(settings: Settings): DesignLibrary {
    return new DesignLibrary(new GitHubLibrary(settings));
  }

  private confirm(text: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.open();
      this.setAsk({
        text,
        tone: 'warning',
        actions: [
          { label: 'Open', primary: true, run: () => { this.setAsk(null); resolve(true); } },
          { label: 'Cancel', run: () => { this.setAsk(null); resolve(false); } },
        ],
      });
    });
  }

  private setAsk(ask: Ask | null): void {
    this.ask = ask;
    this.render();
  }

  // ------------------------------------------------------------- recent

  private remember(path: string): void {
    const library = this.libraryName;
    if (library === null) return;
    const rest = readRecents().filter((recent) => !(recent.library === library && recent.path === path));
    writeRecents([{ library, path, at: Date.now() }, ...rest].slice(0, 20));
  }

  private forget(gone: (recent: Recent) => boolean): void {
    writeRecents(readRecents().filter((recent) => !(recent.library === this.libraryName && gone(recent))));
  }

  // ------------------------------------------------------------- drawing

  private render(): void {
    if (this.element.hidden) return;
    this.closeMenu?.();
    const root = this.element;
    root.replaceChildren();

    const header = el('div', 'library-header');
    const title = el('div', 'library-title');
    title.append(el('h2', '', 'Library'));
    if (this.libraryName !== null) title.append(el('div', 'library-repo', this.libraryName));
    header.append(title);
    if (this.library !== null) {
      header.append(button('Refresh', () => void this.reload(), 'library-icon-button', 'Read the library again'));
    }
    header.append(button('×', () => this.close(), 'library-icon-button library-close', 'Close (Esc)'));
    root.append(header);

    if (this.busy !== null) root.append(el('div', 'library-busy', this.busy));
    if (this.failure !== null) root.append(el('div', 'library-notice library-error', this.failure));
    if (this.ask !== null) root.append(this.renderAsk(this.ask));

    const body = el('div', 'library-body');
    root.append(body);
    if (this.library === null) body.append(this.renderConnect());
    else if (this.mode.kind === 'versions') body.append(this.renderVersions(this.mode));
    else body.append(this.renderBrowse());

    const footer = el('div', 'library-footer');
    footer.append(
      button('Open file…', () => this.host.openFromDisk(), 'tool-button', 'Open a design saved as a file'),
      button('Download', () => this.host.download(), 'tool-button', 'Download this design as a file'),
    );
    if (this.library !== null) {
      footer.append(button('Disconnect', () => this.disconnect(), 'tool-button library-quiet', 'Forget the token in this browser'));
    }
    root.append(footer);
  }

  private renderAsk(ask: Ask): HTMLElement {
    const card = el('form', `library-ask${ask.tone === undefined ? '' : ` library-${ask.tone}`}`);
    card.append(el('div', 'library-ask-text', ask.text));
    let field: HTMLInputElement | HTMLSelectElement | null = null;
    if (ask.input !== undefined) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'feature-text library-input';
      input.value = ask.input.value;
      input.setAttribute('aria-label', ask.input.label);
      field = input;
      card.append(input);
      queueMicrotask(() => {
        input.focus();
        input.select();
      });
    } else if (ask.select !== undefined) {
      const select = document.createElement('select');
      select.className = 'feature-select library-input';
      select.setAttribute('aria-label', ask.select.label);
      for (const option of ask.select.options) {
        const item = document.createElement('option');
        item.value = option.value;
        item.textContent = option.label;
        select.append(item);
      }
      select.value = ask.select.value;
      field = select;
      card.append(select);
    }
    const actions = el('div', 'library-ask-actions');
    for (const action of ask.actions) {
      const press = button(action.label, () => void action.run(field?.value ?? ''), `tool-button${action.primary === true ? ' tool-primary' : ''}`);
      if (action.primary === true) press.type = 'submit';
      actions.append(press);
    }
    card.append(actions);
    // Enter does what the primary button does.
    card.addEventListener('submit', (event) => event.preventDefault());
    return card;
  }

  private renderConnect(): HTMLElement {
    const form = el('form', 'library-connect');
    form.append(
      el(
        'p',
        '',
        'Designs are kept in a private GitHub repository: every save is a version, and a save over ' +
          'a change made on another computer is refused, not lost.',
      ),
    );
    const steps = el('ol', 'library-steps');
    steps.append(
      el('li', '', 'Make a private repository on GitHub, for example wirecad-library.'),
      el('li', '', ''),
      el('li', '', 'Paste its owner, name and the token here. The token stays in this browser.'),
    );
    const tokenStep = steps.children[1]!;
    const link = document.createElement('a');
    link.href = TOKEN_PAGE;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Make a fine-grained token';
    tokenStep.append(link, document.createTextNode(' for only that repository, with Contents: Read and write, and nothing else.'));
    form.append(steps);

    const field = (label: string, name: string, type = 'text', placeholder = ''): HTMLInputElement => {
      const row = el('label', 'library-field');
      row.append(el('span', '', label));
      const input = document.createElement('input');
      input.type = type;
      input.name = name;
      input.placeholder = placeholder;
      input.className = 'feature-text';
      input.autocomplete = 'off';
      row.append(input);
      form.append(row);
      return input;
    };
    const owner = field('Owner', 'owner', 'text', 'your GitHub name');
    const repo = field('Repository', 'repo', 'text', 'wirecad-library');
    const token = field('Token', 'token', 'password', 'github_pat_…');

    const submit = button('Connect', () => undefined, 'tool-button tool-primary');
    submit.type = 'submit';
    form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      // `owner/repo` pasted into the first box is taken as both.
      let o = owner.value.trim();
      let r = repo.value.trim();
      if (o.includes('/') && r === '') [o, r] = o.split('/', 2) as [string, string];
      const t = token.value.trim();
      if (o === '' || r === '' || t === '') {
        this.failure = 'Fill in the owner, the repository and the token';
        this.render();
        return;
      }
      this.connect({ owner: o, repo: r, token: t });
    });
    return form;
  }

  private renderBrowse(): HTMLElement {
    const wrap = el('div', 'library-browse');
    const snapshot = this.library!.snapshot;

    const bar = el('div', 'library-bar');
    const crumbs = el('div', 'library-crumbs');
    const parts = this.folder === '' ? [] : this.folder.split('/');
    const crumb = (label: string, folder: string) => {
      const press = button(label, () => this.navigate(folder), 'library-crumb');
      if (folder === this.folder) press.classList.add('is-here');
      crumbs.append(press);
    };
    crumb('Library', '');
    parts.forEach((part, at) => {
      crumbs.append(el('span', 'library-crumb-sep', '›'));
      crumb(part, parts.slice(0, at + 1).join('/'));
    });
    bar.append(crumbs);
    const actions = el('div', 'library-bar-actions');
    actions.append(
      button('New folder', () => this.askNewFolder(), 'tool-button', 'Make a folder here'),
      button('Save here…', () => this.saveAs(), 'tool-button', 'Save the design on screen into this folder'),
    );
    bar.append(actions);
    wrap.append(bar);

    if (snapshot === null) {
      wrap.append(el('div', 'library-empty', this.busy === null ? 'Not read yet.' : ''));
      return wrap;
    }

    if (this.folder === '') {
      const recents = readRecents()
        .filter((recent) => recent.library === this.libraryName && snapshot.files.has(recent.path))
        .slice(0, RECENT_COUNT);
      if (recents.length > 0) {
        wrap.append(el('h3', 'library-section', 'Recent'));
        const grid = el('div', 'library-grid library-recent');
        for (const recent of recents) {
          const entry = this.entryFor(recent.path, snapshot.files);
          grid.append(this.renderDesign(entry, folderOf(recent.path) === '' ? null : folderOf(recent.path)));
        }
        wrap.append(grid);
        wrap.append(el('h3', 'library-section', 'All designs'));
      }
    }

    const view = viewFolder(snapshot.files, this.folder);
    const grid = el('div', 'library-grid');
    for (const name of view.folders) grid.append(this.renderFolder(name));
    for (const entry of view.designs) grid.append(this.renderDesign(entry, null));
    if (view.folders.length === 0 && view.designs.length === 0) {
      wrap.append(
        el('div', 'library-empty', this.folder === '' ? 'Nothing saved yet. Save the design on screen with Ctrl+S.' : 'This folder is empty.'),
      );
    }
    wrap.append(grid);
    return wrap;
  }

  private renderFolder(name: string): HTMLElement {
    const folder = this.folder === '' ? name : `${this.folder}/${name}`;
    const tile = el('div', 'library-tile library-folder');
    tile.dataset.folder = folder;
    const picture = el('div', 'library-picture library-folder-picture');
    picture.append(folderGlyph());
    tile.append(picture, el('div', 'library-name', name));
    tile.addEventListener('click', () => this.navigate(folder));
    this.attachMenu(tile, name, [
      { action: 'open', label: 'Open' },
      { action: 'rename', label: 'Rename…', divide: true },
      { action: 'move', label: 'Move to…' },
      { action: 'delete', label: 'Delete…', divide: true },
    ], (action) => {
      const path = folderPath(folder);
      if (action === 'open') this.navigate(folder);
      if (action === 'rename') this.askRename(path, name);
      if (action === 'move') this.askMove(path, name);
      if (action === 'delete') this.askDelete(path, `the folder ${name} and everything in it`, name);
    });
    return tile;
  }

  private renderDesign(entry: DesignEntry, where: string | null): HTMLElement {
    const tile = el('div', 'library-tile library-design');
    tile.dataset.path = entry.path;
    const current = this.host.current();
    if (current !== null && current.library === this.libraryName && current.path === entry.path) {
      tile.classList.add('is-open');
    }
    const picture = el('div', 'library-picture');
    if (entry.thumbnail !== null) {
      const image = document.createElement('img');
      image.alt = '';
      picture.append(image);
      void this.picture(entry.thumbnail).then((url) => {
        if (url !== null) image.src = url;
      });
    } else {
      picture.append(el('span', 'library-no-picture', 'no picture'));
    }
    tile.append(picture, el('div', 'library-name', entry.name));
    if (where !== null) tile.append(el('div', 'library-where', where));
    tile.addEventListener('click', () => void this.openEntry(entry));
    this.attachMenu(tile, entry.name, [
      { action: 'open', label: 'Open' },
      { action: 'versions', label: 'Versions…' },
      { action: 'rename', label: 'Rename…', divide: true },
      { action: 'move', label: 'Move to…' },
      { action: 'delete', label: 'Delete…', divide: true },
    ], (action) => {
      if (action === 'open') void this.openEntry(entry);
      if (action === 'versions') void this.showVersions(entry);
      if (action === 'rename') this.askRename(entry.path, entry.name);
      if (action === 'move') this.askMove(entry.path, entry.name);
      if (action === 'delete') this.askDelete(entry.path, entry.name, entry.name);
    });
    return tile;
  }

  /** A tile's menu, from its ⋯ button or a right-click. */
  private attachMenu(
    tile: HTMLElement,
    title: string,
    items: { action: string; label: string; divide?: boolean }[],
    choose: (action: string) => void,
  ): void {
    const open = (clientX: number, clientY: number) => {
      this.closeMenu?.();
      this.closeMenu = showMenu(document.body, { title, items, clientX, clientY, onChoose: choose });
    };
    const more = button('⋯', () => undefined, 'library-more', 'More');
    more.addEventListener('click', (event) => {
      event.stopPropagation();
      const box = more.getBoundingClientRect();
      open(box.left, box.bottom);
    });
    tile.append(more);
    tile.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      open(event.clientX, event.clientY);
    });
  }

  private renderVersions(mode: Extract<Mode, { kind: 'versions' }>): HTMLElement {
    const wrap = el('div', 'library-versions');
    const bar = el('div', 'library-bar');
    bar.append(button('‹ Back', () => { this.mode = { kind: 'browse' }; this.render(); }, 'tool-button'));
    bar.append(el('div', 'library-versions-title', `Versions of ${mode.entry.name}`));
    wrap.append(bar);
    if (mode.versions === null) return wrap;
    wrap.append(
      el('p', 'library-hint', 'Opening an older version puts it on screen; saving it then makes it the newest version again.'),
    );
    const list = el('ol', 'library-version-list');
    mode.versions.forEach((version, at) => {
      const number = mode.versions!.length - at;
      const row = el('li', 'library-version');
      row.append(el('span', 'library-version-number', `v${number}`));
      const about = el('span', 'library-version-about');
      about.append(
        el('span', '', formatDate(version.date)),
        el('span', 'library-version-message', version.message.split('\n')[0] ?? ''),
      );
      row.append(about);
      row.append(
        at === 0
          ? el('span', 'library-version-latest', 'newest')
          : button('Open', () => void this.openEntry(mode.entry, version, number), 'tool-button'),
      );
      list.append(row);
    });
    wrap.append(list);
    return wrap;
  }

  private async showVersions(entry: DesignEntry): Promise<void> {
    this.mode = { kind: 'versions', entry, versions: null };
    await this.run(`Reading the versions of ${entry.name}…`, async (library) => {
      const versions = await library.versions(entry.path);
      if (this.mode.kind === 'versions' && this.mode.entry === entry) this.mode = { kind: 'versions', entry, versions };
    });
  }

  // ------------------------------------------------------------- questions

  private askNewFolder(): void {
    this.setAsk({
      text: `New folder in ${this.folderLabel(this.folder)}`,
      input: { value: '', label: 'Folder name' },
      actions: [
        {
          label: 'Make',
          primary: true,
          run: async (name) => {
            const refusal = nameRefusal(name);
            if (refusal !== null) {
              this.setAsk({ ...this.ask!, text: refusal, tone: 'error', input: { value: name, label: 'Folder name' } });
              return;
            }
            const folder = this.folder === '' ? name : `${this.folder}/${name}`;
            if (allFolders(this.library!.snapshot?.files ?? new Map()).includes(folder)) {
              this.setAsk({ ...this.ask!, text: `${name} is already here`, tone: 'error', input: { value: name, label: 'Folder name' } });
              return;
            }
            this.setAsk(null);
            await this.run(`Making ${name}…`, async (library) => {
              await library.createFolder(folder);
            });
          },
        },
        { label: 'Cancel', run: () => this.setAsk(null) },
      ],
    });
  }

  private askRename(path: string, name: string): void {
    this.setAsk({
      text: `Rename ${name}`,
      input: { value: name, label: 'New name' },
      actions: [
        {
          label: 'Rename',
          primary: true,
          run: async (next) => {
            const refusal = nameRefusal(next);
            if (refusal !== null) {
              this.setAsk({ ...this.ask!, text: refusal, tone: 'error', input: { value: next, label: 'New name' } });
              return;
            }
            if (next === name) {
              this.setAsk(null);
              return;
            }
            const parent = path.slice(0, path.lastIndexOf('/'));
            const to = isDesign(path) ? `${parent}/${next}.json` : `${parent}/${next}`;
            await this.move(path, to, name);
          },
        },
        { label: 'Cancel', run: () => this.setAsk(null) },
      ],
    });
  }

  private askMove(path: string, name: string): void {
    const files = this.library!.snapshot?.files ?? new Map<string, string>();
    const here = isDesign(path) ? folderOf(path) : path.slice(ROOT.length + 1);
    // A folder cannot go inside itself.
    const options = allFolders(files)
      .filter((folder) => isDesign(path) || (folder !== here && !folder.startsWith(`${here}/`)))
      .map((folder) => ({ value: folder, label: this.folderLabel(folder) }));
    this.setAsk({
      text: `Move ${name} to`,
      select: { options, value: isDesign(path) ? here : (options[0]?.value ?? ''), label: 'Folder' },
      actions: [
        {
          label: 'Move',
          primary: true,
          run: async (folder) => {
            const base = path.slice(path.lastIndexOf('/') + 1);
            const to = `${folderPath(folder)}/${base}`;
            if (to === path) {
              this.setAsk(null);
              return;
            }
            await this.move(path, to, name);
          },
        },
        { label: 'Cancel', run: () => this.setAsk(null) },
      ],
    });
  }

  private askDelete(path: string, what: string, name: string): void {
    this.setAsk({
      text: `Delete ${what}? It goes from the library; its versions stay in the repository's history.`,
      tone: 'warning',
      actions: [
        { label: 'Delete', primary: true, run: () => this.remove(path, name) },
        { label: 'Cancel', run: () => this.setAsk(null) },
      ],
    });
  }

  // ------------------------------------------------------------- helpers

  private navigate(folder: string): void {
    this.folder = folder;
    this.mode = { kind: 'browse' };
    this.ask = null;
    this.render();
  }

  private folderLabel(folder: string): string {
    return folder === '' ? 'Library' : `Library › ${folder.split('/').join(' › ')}`;
  }

  private entryFor(path: string, files: ReadonlyMap<string, string>): DesignEntry {
    const thumbnail = files.get(`${path.slice(0, -'.json'.length)}.png`) ?? null;
    return { path, name: nameOf(path), sha: files.get(path)!, thumbnail };
  }

  private async picture(sha: string): Promise<string | null> {
    const known = this.pictures.get(sha);
    if (known !== undefined) return known;
    try {
      const bytes = await this.library!.thumbnail(sha);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/png' }));
      this.pictures.set(sha, url);
      return url;
    } catch {
      return null;
    }
  }
}

function readSettings(): Settings | null {
  try {
    const stored = window.localStorage.getItem(SETTINGS_KEY);
    if (stored === null) return null;
    const parsed = JSON.parse(stored) as Partial<Settings>;
    if (typeof parsed.owner !== 'string' || typeof parsed.repo !== 'string' || typeof parsed.token !== 'string') return null;
    return { owner: parsed.owner, repo: parsed.repo, token: parsed.token };
  } catch {
    return null;
  }
}

function readRecents(): Recent[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]') as Recent[];
    return Array.isArray(parsed) ? parsed.filter((recent) => typeof recent.path === 'string') : [];
  } catch {
    return [];
  }
}

function writeRecents(recents: Recent[]): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(recents));
  } catch {
    // A recent list is a convenience; without storage there is none.
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className !== '') element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(label: string, onClick: () => void, className: string, title?: string): HTMLButtonElement {
  const press = document.createElement('button');
  press.type = 'button';
  press.className = className;
  press.textContent = label;
  if (title !== undefined) press.title = title;
  press.addEventListener('click', onClick);
  return press;
}

function folderGlyph(): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 48 36');
  svg.setAttribute('class', 'library-folder-glyph');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M3 7a3 3 0 0 1 3-3h12l4 5h20a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z');
  svg.append(path);
  return svg;
}
