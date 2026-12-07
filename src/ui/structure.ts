import type { BodyEntry } from '../core/bodies.js';
import { bodyOf, type BodyKey } from '../core/body.js';
import type { NodeId, PortId } from '../core/types.js';

/**
 * The sidebar's list of what the design is made of.
 *
 * Bodies for now, each named by where it was born and found where it is now.
 * Clicking a row selects that body, as clicking it in the view does; a body
 * is renamed and recoloured here, and nothing else here changes the design. Components, instances and joints
 * join it as they are built (docs/product-structure.md).
 */
/** Which a body is, once a solve has said: the graph alone cannot tell. */
export type BodyForm = 'solid' | 'sheet';

/** A body as the panel lists it: what the design says of it, and its colour. */
export interface StructureEntry extends BodyEntry {
  colour: string;
}

export class StructurePanel {
  private entries: readonly StructureEntry[] = [];
  private forms: ReadonlyMap<BodyKey, BodyForm> = new Map();
  private selected: { node: NodeId; port?: PortId } | null = null;

  constructor(
    private readonly element: HTMLElement,
    private readonly onPick: (body: BodyKey) => void,
    /**
     * A right-click: on a body's row, or on the panel around the rows, which
     * means the whole design.
     */
    private readonly onMenu: (body: BodyKey | null, clientX: number, clientY: number) => void,
    /** A new name typed for the body born at `origin`; empty means its default. */
    private readonly onRename: (origin: BodyKey, name: string) => void,
    /** The body's colour swatch was clicked, here on the page. */
    private readonly onColour: (body: BodyKey, clientX: number, clientY: number) => void,
  ) {
    const card = element.closest('.side-card') ?? element;
    card.addEventListener('contextmenu', (event) => {
      const mouse = event as MouseEvent;
      mouse.preventDefault();
      const row = (mouse.target as Element | null)?.closest<HTMLElement>('.structure-row');
      this.onMenu((row?.dataset.body as BodyKey | undefined) ?? null, mouse.clientX, mouse.clientY);
    });
  }

  /** Every body listed, as the panel knows them. */
  bodies(): BodyKey[] {
    return this.entries.map((entry) => entry.body);
  }

  setBodies(entries: readonly StructureEntry[]): void {
    const same =
      entries.length === this.entries.length &&
      entries.every((entry, index) => {
        const was = this.entries[index]!;
        return (
          entry.body === was.body &&
          entry.name === was.name &&
          entry.hidden === was.hidden &&
          entry.colour === was.colour
        );
      });
    this.entries = entries;
    if (!same) this.render();
  }

  /** What each body is, as far as the solves so far have said. */
  setForms(forms: ReadonlyMap<BodyKey, BodyForm>): void {
    const changed =
      forms.size !== this.forms.size ||
      [...forms].some(([key, form]) => this.forms.get(key) !== form);
    this.forms = new Map(forms);
    if (changed) this.render();
  }

  setSelection(selected: { node: NodeId; port?: PortId } | null): void {
    this.selected = selected === null ? null : { ...selected };
    this.markSelection();
  }

  private render(): void {
    this.element.replaceChildren();

    if (this.entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'panel-empty';
      empty.textContent = 'Nothing solid yet. Extrude a sketch to make a body.';
      this.element.append(empty);
      return;
    }

    for (const entry of this.entries) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'structure-row';
      row.dataset.body = entry.body;
      if (entry.hidden) {
        row.classList.add('structure-hidden');
        row.title = 'Hidden with the eye';
      }

      const icon = document.createElement('span');
      icon.className = 'structure-icon';
      icon.innerHTML =
        '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
        '<path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5z"/><path d="M2.5 5 8 8.2 13.5 5M8 8.2v6"/></svg>';

      const name = document.createElement('span');
      name.className = 'structure-name';
      name.textContent = entry.name;

      const sheet = this.forms.get(entry.body) === 'sheet';
      if (sheet) row.classList.add('structure-sheet');
      const kind = document.createElement('span');
      kind.className = 'structure-kind';
      kind.textContent = sheet ? 'Surface' : 'Body';

      // A span, not a button: the row is a button already, and one may not
      // hold another.
      const swatch = document.createElement('span');
      swatch.className = 'structure-swatch';
      swatch.style.background = entry.colour;
      swatch.title = 'Colour — click to change';
      swatch.addEventListener('click', (event) => {
        event.stopPropagation();
        this.onColour(entry.body, event.clientX, event.clientY);
      });
      swatch.addEventListener('dblclick', (event) => event.stopPropagation());

      row.append(icon, name, swatch, kind);
      row.title = 'Double-click to rename';
      row.addEventListener('click', () => this.onPick(entry.body));
      row.addEventListener('dblclick', (event) => {
        event.preventDefault();
        this.beginRename(name, entry);
      });
      this.element.append(row);
    }

    this.markSelection();
  }

  /** Types over a body's name in place: Enter keeps it, Escape or leaving puts it back. */
  private beginRename(nameEl: HTMLElement, entry: BodyEntry): void {
    const field = document.createElement('input');
    field.type = 'text';
    field.className = 'structure-rename';
    field.value = entry.name;
    let done = false;
    const finish = (keep: boolean): void => {
      if (done) return;
      done = true;
      field.replaceWith(nameEl);
      if (keep && field.value.trim() !== entry.name) this.onRename(entry.origin, field.value);
    };
    field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
    });
    field.addEventListener('blur', () => finish(true));
    // A click in the field is typing, not picking the row.
    field.addEventListener('click', (event) => event.stopPropagation());
    nameEl.replaceWith(field);
    field.focus();
    field.select();
  }

  private markSelection(): void {
    const selected = this.selected;
    for (const row of this.element.querySelectorAll<HTMLElement>('.structure-row')) {
      const { node, port } = bodyOf(row.dataset.body as BodyKey);
      const on =
        selected !== null &&
        selected.node === node &&
        (selected.port === undefined || selected.port === port);
      row.classList.toggle('structure-selected', on);
    }
  }
}
