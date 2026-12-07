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
 * A plain `window.open` rather than Document Picture-in-Picture: that is
 * Chromium's alone, and keeps its window over everything else, which a panel
 * this size should not.
 */

export interface EditorWindowHooks {
  /** The window is up and holds the editor: lend it what it needs. */
  onOpen(popup: Window): void;
  /** The editor is back on the page, whichever way the window went. */
  onDock(): void;
}

const NAME = 'wirecad-node-editor';

export class EditorWindow {
  private popup: Window | null = null;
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

  /**
   * Opens the window, from inside a click: a browser blocks a popup asked for
   * at any other moment. False when it was blocked anyway.
   */
  open(): boolean {
    if (this.popup !== null) {
      this.popup.focus();
      return true;
    }

    const rect = this.element.getBoundingClientRect();
    const width = Math.max(Math.round(rect.width), 720);
    const height = Math.max(Math.round(rect.height), 480);
    const popup = window.open(
      '',
      NAME,
      `popup,width=${width},height=${height},left=${window.screenX + 40},top=${window.screenY + 80}`,
    );
    if (popup === null) return false;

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
