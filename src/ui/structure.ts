import type { BodyEntry } from '../core/bodies.js';
import { bodyOf, type BodyKey } from '../core/body.js';
import type { NodeId, PortId } from '../core/types.js';

/**
 * The sidebar's list of what the design is made of.
 *
 * Bodies for now, each named by where it was born and found where it is now.
 * Read-only: clicking a row selects that body, as clicking it in the view
 * does, and nothing here changes the design. Components, instances and joints
 * join it as they are built (docs/product-structure.md).
 */
export class StructurePanel {
  private entries: readonly BodyEntry[] = [];
  private selected: { node: NodeId; port?: PortId } | null = null;

  constructor(
    private readonly element: HTMLElement,
    private readonly onPick: (body: BodyKey) => void,
  ) {}

  setBodies(entries: readonly BodyEntry[]): void {
    const same =
      entries.length === this.entries.length &&
      entries.every((entry, index) => {
        const was = this.entries[index]!;
        return (
          entry.body === was.body &&
          entry.name === was.name &&
          entry.hidden === was.hidden
        );
      });
    this.entries = entries;
    if (!same) this.render();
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

      const kind = document.createElement('span');
      kind.className = 'structure-kind';
      kind.textContent = 'Body';

      row.append(icon, name, kind);
      row.addEventListener('click', () => this.onPick(entry.body));
      this.element.append(row);
    }

    this.markSelection();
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
