/**
 * The node editor, taken off the page into a window of its own and put back.
 *
 * The editor's element is moved, not rebuilt: it keeps its listeners, its
 * view, its selection and the field being typed in, and the rest of the app
 * goes on talking to the same object. What does not travel with an element is
 * anything bound to the page it came from — the stylesheets, the keyboard
 * shortcuts on the main document, the animation clock — and the caller is
 * told when the window opens so that it can lend those to it.
 *
 * Two kinds of window. A floating one, Document Picture-in-Picture, has no
 * address bar and stays over everything — over the main window, which is the
 * point, and over every other application, which is the price. Only Chromium
 * browsers have it, it cannot be maximised, and there is one per browser. An
 * ordinary `window.open` popup works everywhere and can be maximised, but goes
 * behind whatever is clicked next. The person chooses; floating is offered
 * first where it exists.
 */

export type EditorWindowKind = 'floating' | 'window';

interface DocumentPictureInPicture {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

export interface EditorWindowHooks {
  /** The window is up and holds the editor: lend it what it needs. */
  onOpen(popup: Window): void;
  /** The editor is back on the page, whichever way the window went. */
  onDock(): void;
}

const NAME = 'wirecad-node-editor';

export class EditorWindow {
  private popup: Window | null = null;
  private openKind: EditorWindowKind | null = null;
  private home: { parent: Node; before: Node | null } | null = null;
  private watchClosed: number | null = null;
  private styleMirror: MutationObserver | null = null;

  constructor(
    private readonly element: HTMLElement,
    private readonly hooks: EditorWindowHooks,
  ) {
    // A reload or a closed tab would otherwise leave the window behind,
    // empty, with nothing to put back into.
    window.addEventListener('pagehide', () => this.popup?.close());
  }

  get isOpen(): boolean {
    return this.popup !== null;
  }

  /** The window the editor is drawn in now. */
  get host(): Window {
    return this.popup ?? window;
  }

  /** Whether this browser can float a window over the others. */
  static get canFloat(): boolean {
    return 'documentPictureInPicture' in window && window.isSecureContext;
  }

  /** Which kind of window the editor is in, or null while it is docked. */
  get kind(): EditorWindowKind | null {
    return this.openKind;
  }

  /**
   * Opens the window, from inside a click: a browser refuses either kind asked
   * for at any other moment. False when it was refused anyway.
   */
  async open(kind: EditorWindowKind): Promise<boolean> {
    if (this.popup !== null) {
      this.popup.focus();
      return true;
    }

    const rect = this.element.getBoundingClientRect();
    const width = Math.max(Math.round(rect.width), 720);
    const height = Math.max(Math.round(rect.height), 480);

    let popup: Window | null = null;
    if (kind === 'floating' && EditorWindow.canFloat) {
      const pip = Reflect.get(window, 'documentPictureInPicture') as DocumentPictureInPicture;
      try {
        // Asked before anything else is awaited: the click's permission to
        // open a window does not outlast the task it arrived in.
        popup = await pip.requestWindow({ width, height });
      } catch {
        return false;
      }
    } else {
      popup = window.open(
        '',
        NAME,
        `popup,width=${width},height=${height},left=${window.screenX + 40},top=${window.screenY + 80}`,
      );
    }
    if (popup === null) return false;
    return this.adopt(popup, kind === 'floating' && EditorWindow.canFloat ? 'floating' : 'window');
  }

  private adopt(popup: Window, kind: EditorWindowKind): boolean {
    const doc = popup.document;
    // A window of this name that outlived the page that opened it holds a
    // stale editor; this page's editor replaces it.
    doc.body.replaceChildren();
    doc.title = `Nodes — ${document.title}`;
    doc.documentElement.lang = document.documentElement.lang;
    doc.body.className = 'editor-window';

    this.mirrorStyles(doc);

    const parent = this.element.parentNode;
    if (parent === null) {
      popup.close();
      return false;
    }
    this.home = { parent, before: this.element.nextSibling };
    doc.body.append(doc.adoptNode(this.element));
    this.popup = popup;
    this.openKind = kind;

    // Closing either kind, or the floating one's "back to tab", ends here.
    popup.addEventListener('pagehide', () => this.dock());
    // Some browsers skip pagehide when a popup is closed from its own frame;
    // the property is the one thing every browser keeps up to date.
    this.watchClosed = window.setInterval(() => {
      if (popup.closed) this.dock();
    }, 500);

    this.hooks.onOpen(popup);
    popup.focus();
    this.element.focus();
    return true;
  }

  /** Puts the editor back where it was on the page, and closes the window. */
  dock(): void {
    const popup = this.popup;
    if (popup === null || this.home === null) return;
    this.popup = null;
    this.openKind = null;

    if (this.watchClosed !== null) window.clearInterval(this.watchClosed);
    this.watchClosed = null;
    this.styleMirror?.disconnect();
    this.styleMirror = null;

    const { parent, before } = this.home;
    this.home = null;
    parent.insertBefore(document.adoptNode(this.element), before);
    if (!popup.closed) popup.close();

    this.hooks.onDock();
  }

  /**
   * Gives the window the page's styles, and keeps giving them: in development
   * a stylesheet is replaced in place on every save, and a popup left with the
   * old one would look broken for no reason of its own.
   */
  private mirrorStyles(doc: Document): void {
    const copy = (): void => {
      for (const old of doc.head.querySelectorAll('[data-mirrored]')) old.remove();
      for (const source of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
        const clone = doc.createElement(source.tagName.toLowerCase());
        for (const attribute of source.getAttributeNames()) {
          clone.setAttribute(attribute, source.getAttribute(attribute)!);
        }
        // A relative href would resolve against about:blank and load nothing.
        if (source instanceof HTMLLinkElement) clone.setAttribute('href', source.href);
        clone.textContent = source.textContent;
        clone.setAttribute('data-mirrored', '');
        doc.head.append(clone);
      }
    };

    copy();
    this.styleMirror = new MutationObserver(copy);
    this.styleMirror.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
}
