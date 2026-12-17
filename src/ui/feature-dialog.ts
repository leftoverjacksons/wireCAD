import { givenName } from '../core/bodies.js';
import { bodyKey, bodyOf, type BodyKey } from '../core/body.js';
import type { Graph } from '../core/graph.js';
import { removeAndHeal } from '../core/rewire.js';
import { listOfNode, listRefs, setListRefs, type RefEntry } from '../core/lists.js';
import { PIECE_TYPE, addPieces, defaultPieceName, piecesOf } from '../core/pieces.js';
import type { NodeId, PortId, PortRef, Value, Vec3 } from '../core/types.js';
import type { FeatureSpec, OperandSpec, PlaneChoice, TextSpec } from './features.js';
import type { EdgeRef } from '../nodes/edges.js';
import type { FaceRef } from '../nodes/faceref.js';
import { packEdgeRefs, unpackEdgeRefs } from '../nodes/edges.js';
import {
  FACE_SELECTOR_PORTS,
  buildFeature,
  candidatesFor,
  placeDownstream,
  outputPortFor,
  resolvePlaneSource,
  slotOf,
  slotPort,
  specForNode,
} from './features.js';
import { edgeRefCount } from '../nodes/edges.js';
import type { ContactAnswer, ContactRequest } from '../worker/protocol.js';
import type { Stipulated } from './extrude-default.js';
import { defaultExtrude } from './extrude-default.js';

export interface FeatureDialogCallbacks {
  onBeforeChange(): void;
  /** The last capture is no longer wanted: a preview was taken back out again. */
  onForget(): void;
  /** `created` is false for an edit, which made no node. */
  onCommit(nodeId: NodeId, created: boolean): void;
  /** The dialog is no longer up, however it ended. */
  onClosed(): void;
  onArmedChanged(armed: boolean): void;
  /** The preview node, or null when there is nothing to show yet. */
  onPreviewChanged(nodeId: NodeId | null): void;
  /** A sketch feature hands its plane off to interactive drawing. */
  onSketch(choice: PlaneChoice): void;
  /** What is chosen, or what the armed slot wants, may have changed. */
  onPicksChanged?(): void;
  /** The pointer is over a picked edge in the list, or has left the list. */
  onEdgeHover?(edge: { body: BodyKey; index: number } | null): void;
}

export interface PickedFace {
  normal: Vec3;
  rank: number;
}

export interface PickedEdge {
  index: number;
  ref: EdgeRef;
}

/**
 * Edges accumulate instead of replacing, and they all have to come off one body,
 * because the references are resolved against whatever solid the feature is fed.
 */
interface EdgeChoice {
  nodeId: NodeId;
  /** Which of the node's bodies, for a node making more than one. */
  port?: PortId;
  /**
   * By the edge's index on the body's mesh. An edge read back from a node
   * being edited has no index until the body is meshed and the reference
   * matched to it; until then it is keyed by a negative number of its own.
   */
  picks: Map<number, EdgeRef>;
}

/** Something already selected, to fill the first operand with. */
export interface Preselection {
  node: NodeId;
  port?: PortId;
}

/**
 * A face of a solid, to be copied off as a surface for an operand that wants
 * one (`copiesFace`). Named by where it sits, as Copy Face names it.
 */
interface CopiedFace {
  kind: 'copy';
  nodeId: NodeId;
  port?: PortId;
  ref: FaceRef;
}

type OperandChoice = PlaneChoice | CopiedFace;

export class FeatureDialog {
  private readonly element: HTMLElement;
  private spec: FeatureSpec | null = null;
  private readonly chosen = new Map<string, OperandChoice>();
  /**
   * The faces after the first, for a face operand that takes several (Shell's
   * open faces). The first is the operand's own choice, as it always was.
   */
  private moreFaces: PickedFace[] = [];
  /**
   * The bodies after the first, for a body operand that takes several
   * (Stitch's surfaces). Wired to the node as `surface1`, `surface2`, …, the
   * ports it grows (`NodeSchema.grows`).
   */
  private moreBodies: OperandChoice[] = [];
  private readonly numbers = new Map<string, number>();
  private readonly texts = new Map<string, string>();
  private readonly choices = new Map<string, string>();
  private armedOperand: string | null = null;
  private message: HTMLElement | null = null;
  /** Why the preview failed to build, as the last solve said. */
  private problem: string | null = null;
  private edges: EdgeChoice | null = null;
  /** Whether the edges read back for an edit have been looked for on the mesh. */
  private edgesPlaced = false;
  private edgeListener: ((choice: EdgeChoice | null) => void) | null = null;
  /** What the feature currently looks like, standing in the graph already. */
  private preview: { nodeId: NodeId; created: NodeId[] } | null = null;
  /**
   * The node being reopened, and the values it held when the dialog opened.
   *
   * Editing creates nothing: the thing on screen is already the thing being
   * changed. So there is no preview to take back out, and Cancel is a matter of
   * putting the numbers back where they were.
   */
  private editing: {
    nodeId: NodeId;
    before: Map<string, number | string>;
    /** The face or edge lists it held, by the port they are on. */
    lists: Map<PortId, RefEntry[]>;
    /** The body each of those lists was picked off, which picking stays on. */
    sources: Map<string, { nodeId: NodeId; port?: PortId }>;
  } | null = null;
  /** Whether the history snapshot taken before the first preview still stands. */
  private captured = false;
  private failure: string | null = null;
  /** The operand set the preview was built from; numbers change without a rebuild. */
  private previewSignature: string | null = null;
  private readonly numberFields = new Map<string, HTMLInputElement>();
  /** The node a new feature goes in after, when the view is rolled back to one. */
  private spliceAt: NodeId | null = null;
  /**
   * What the person has set by hand, which the geometry then leaves alone. The
   * rest of an automatic feature's operation and target follows what it meets.
   */
  private stipulated: Stipulated<BodyKey> = {};
  /** Why the operation and target are what they are, when nobody chose them. */
  private autoReason: string | null = null;

  constructor(
    container: HTMLElement,
    private readonly graph: Graph,
    private readonly callbacks: FeatureDialogCallbacks,
  ) {
    this.element = document.createElement('div');
    this.element.className = 'feature-dialog';
    this.element.hidden = true;
    container.append(this.element);

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isOpen) this.close();
    });
  }

  get isOpen(): boolean {
    return this.spec !== null;
  }

  get isArmed(): boolean {
    return this.armedOperand !== null;
  }

  /**
   * The body several faces are being picked off, while they are: the preview
   * stands over it, so it is kept on screen and is what clicks pick from.
   */
  get facePickSource(): { node: NodeId; port?: PortId } | null {
    const spec = this.spec;
    if (spec === null || this.armedOperand === null) return null;
    const operand = spec.operands.find((o) => o.id === this.armedOperand);
    if (operand?.type !== 'face' || operand.many !== true) return null;
    const choice = this.chosen.get(operand.id);
    return choice?.kind === 'face' ? { node: choice.nodeId, port: choice.port } : null;
  }

  /** What the armed slot wants, if one is armed. */
  get armedType(): string | null {
    const spec = this.spec;
    if (spec === null || this.armedOperand === null) return null;
    return spec.operands.find((o) => o.id === this.armedOperand)?.type ?? null;
  }

  /**
   * The sketches a click could give the armed slot, while it wants a profile:
   * the same ones its list offers, so the view can show every one of them.
   */
  get profileCandidates(): NodeId[] {
    const spec = this.spec;
    if (spec === null || this.armedOperand === null) return [];
    const operand = spec.operands.find((o) => o.id === this.armedOperand);
    if (operand?.type !== 'sketch') return [];
    return [...new Set(candidatesFor(this.graph, 'sketch', this.previewNodes()).map((c) => c.nodeId))];
  }

  /**
   * True while the armed slot takes a whole body — a Union's base or tools —
   * so a click anywhere on a body takes all of it. A slot that copies a face
   * off a solid takes a face, and says so by lighting the face.
   */
  get wantsBody(): boolean {
    const spec = this.spec;
    if (spec === null || this.armedOperand === null) return false;
    const operand = spec.operands.find((o) => o.id === this.armedOperand);
    return operand?.type === 'geometry' && operand.copiesFace !== true;
  }

  /** The bodies chosen so far for the operands that take bodies. */
  get pickedBodies(): { node: NodeId; port?: PortId }[] {
    const spec = this.spec;
    if (spec === null) return [];
    const bodies: { node: NodeId; port?: PortId }[] = [];
    for (const operand of spec.operands) {
      if (operand.type !== 'geometry') continue;
      const first = this.chosen.get(operand.id);
      const all = [
        ...(first === undefined ? [] : [first]),
        ...(this.takesBodies(operand) ? this.moreBodies : []),
      ];
      for (const choice of all) {
        if (choice.kind !== 'node') continue;
        const source = outputPortFor(this.graph, choice.nodeId, 'geometry', choice.port);
        bodies.push(source === null ? { node: choice.nodeId, port: choice.port } : source);
      }
    }
    return bodies;
  }

  /** True while the armed slot wants edges rather than a body or a face. */
  get isPickingEdges(): boolean {
    const spec = this.spec;
    if (spec === null || this.armedOperand === null) return false;
    return spec.operands.find((o) => o.id === this.armedOperand)?.type === 'edges';
  }

  onEdgesChanged(listener: (choice: EdgeChoice | null) => void): void {
    this.edgeListener = listener;
  }

  /**
   * The edges read back from a node being edited and not yet found on its
   * body's mesh, with the body to look for them on.
   */
  get unplacedEdges(): { body: BodyKey; refs: EdgeRef[] } | null {
    const edges = this.edges;
    if (edges === null || this.edgesPlaced) return null;
    const refs = [...edges.picks].filter(([key]) => key < 0).map(([, ref]) => ref);
    if (refs.length === 0) return null;
    const source = outputPortFor(this.graph, edges.nodeId, 'geometry', edges.port);
    return source === null ? null : { body: bodyKey(source.node, source.port), refs };
  }

  /**
   * Where on the mesh each of `unplacedEdges` is, in its order: -1 for one no
   * longer there, which stays listed so it can be dropped.
   */
  placeEdges(indices: readonly number[]): void {
    const edges = this.edges;
    if (edges === null) return;
    this.edgesPlaced = true;
    let at = 0;
    const picks = new Map<number, EdgeRef>();
    for (const [key, ref] of edges.picks) {
      if (key >= 0) {
        picks.set(key, ref);
        continue;
      }
      const index = indices[at++] ?? -1;
      picks.set(index >= 0 && !picks.has(index) ? index : key, ref);
    }
    edges.picks = picks;
    this.edgeListener?.(edges);
    this.render();
  }

  /**
   * Where in the history a new feature belongs.
   *
   * Building while the view is rolled back to a node puts the feature in at
   * that node rather than on the end of the chain — the same splice moving a
   * body uses, and the reason rolling back is somewhere to work.
   */
  setSpliceAt(nodeId: NodeId | null): void {
    this.spliceAt = nodeId;
  }

  open(spec: FeatureSpec, preselected: Preselection | null): void {
    // Whatever was open is abandoned, preview and all.
    if (this.spec !== null) this.close();

    this.spec = spec;
    this.editing = null;
    this.chosen.clear();
    this.moreFaces = [];
    this.moreBodies = [];
    this.numbers.clear();
    this.texts.clear();
    this.choices.clear();
    this.armedOperand = null;
    this.edges = null;
    this.stipulated = {};
    this.autoReason = null;
    this.edgeListener?.(null);

    for (const number of spec.numbers) this.numbers.set(number.id, number.value);
    for (const text of spec.texts ?? []) this.texts.set(text.id, '');
    for (const choice of spec.choices ?? []) this.choices.set(choice.id, choice.value);

    if (preselected !== null) {
      // A prior selection is a node, which cannot stand in for a picked face.
      const first = spec.operands[0];
      if (
        first !== undefined &&
        first.type !== 'face' &&
        outputPortFor(this.graph, preselected.node, first.type, preselected.port) !== null
      ) {
        this.chosen.set(first.id, { kind: 'node', nodeId: preselected.node, port: preselected.port });
      }
    }

    this.render();
    this.armNextEmpty();
    this.refreshPreview();
  }

  /**
   * Reopens the feature a node already is.
   *
   * The dialog loads what the node is holding and writes changes straight back
   * to it, so what is on screen is the feature itself rather than a stand-in
   * for one. Nothing is created and nothing is rewired: what it is built on is
   * shown but not changed here, because changing that means new nodes, and the
   * graph is where wires are moved.
   */
  openOn(nodeId: NodeId): boolean {
    const spec = specForNode(this.graph, nodeId);
    if (spec === null) return false;

    if (this.spec !== null) this.close();

    this.spec = spec;
    this.chosen.clear();
    this.moreFaces = [];
    this.moreBodies = [];
    this.numbers.clear();
    this.texts.clear();
    this.choices.clear();
    this.armedOperand = null;
    this.edges = null;
    this.edgesPlaced = false;
    this.edgeListener?.(null);

    // The values as the node actually answers for them, which is its literal
    // where it has one and the port's default where it does not. Writing a
    // default back as a literal says exactly the same thing, so restoring on
    // Cancel needs no way to unset a port.
    const before = new Map<string, number | string>();
    for (const number of spec.numbers) {
      const value = Number(this.graph.inputValue(nodeId, number.id) ?? number.value);
      this.numbers.set(number.id, value);
      before.set(number.id, value);
    }
    for (const choice of spec.choices ?? []) {
      const value = String(this.graph.inputValue(nodeId, choice.id) ?? choice.value);
      this.choices.set(choice.id, value);
      before.set(choice.id, value);
    }
    for (const text of spec.texts ?? []) {
      const value = this.readText(nodeId, text);
      this.texts.set(text.id, value);
      before.set(text.id, value);
    }

    const lists = new Map<PortId, RefEntry[]>();
    const list = listOfNode(this.graph, nodeId);
    if (list !== null) lists.set(list.port, listRefs(this.graph, nodeId, list.port));
    this.editing = { nodeId, before, lists, sources: new Map() };
    this.loadOperands(spec, nodeId);
    this.render();
    this.callbacks.onArmedChanged(false);
    if (this.edges !== null) this.edgeListener?.(this.edges);
    this.callbacks.onPreviewChanged(nodeId);
    return true;
  }

  /** What the node is built on, read back from its own wires. */
  private loadOperands(spec: FeatureSpec, nodeId: NodeId): void {
    for (const operand of spec.operands) {
      if (this.takesBodies(operand)) {
        const wires = this.manyWires(operand, nodeId);
        const [first, ...rest] = wires.map(
          (wire): OperandChoice => ({ kind: 'node', nodeId: wire.from.node, port: wire.from.port }),
        );
        if (first !== undefined) this.chosen.set(operand.id, first);
        this.moreBodies = rest;
        continue;
      }
      const wire = this.graph.incomingEdge(nodeId, operand.id);
      if (wire === undefined) continue;

      this.editing?.sources.set(operand.id, { nodeId: wire.from.node, port: wire.from.port });

      if (operand.type === 'face') {
        // Read where the node reads them: its own inputs, or the Face
        // Selection wired in when the list is out.
        const list = listOfNode(this.graph, nodeId);
        // Faces are not named yet; any name in the list is not theirs to read.
        const refs =
          list === null
            ? FACE_SELECTOR_PORTS.map((port) => Number(this.graph.inputValue(nodeId, port) ?? 0))
            : listRefs(this.graph, nodeId, list.port).map(Number);
        const faces: PickedFace[] = [];
        for (let i = 0; i + 3 < refs.length; i += 4) {
          faces.push({ normal: { x: refs[i]!, y: refs[i + 1]!, z: refs[i + 2]! }, rank: refs[i + 3]! });
        }
        const [first, ...rest] = faces;
        if (first !== undefined) {
          this.chosen.set(operand.id, { kind: 'face', nodeId: wire.from.node, port: wire.from.port, ...first });
        }
        this.moreFaces = operand.many === true ? rest : [];
        continue;
      }

      if (operand.type === 'edges') {
        const refs = unpackEdgeRefs(listRefs(this.graph, nodeId, 'edges'));
        const picks = new Map<number, EdgeRef>(refs.map((ref, at) => [-(at + 1), ref]));
        this.edges = { nodeId: wire.from.node, port: wire.from.port, picks };
        if (picks.size > 0) this.chosen.set(operand.id, { kind: 'node', nodeId: wire.from.node, port: wire.from.port });
        continue;
      }

      this.chosen.set(operand.id, { kind: 'node', nodeId: wire.from.node, port: wire.from.port });
    }
  }

  get isEditing(): boolean {
    return this.editing !== null;
  }

  /** Puts the numbers back where the dialog found them. */
  private restoreEdit(): void {
    const editing = this.editing;
    this.editing = null;
    if (editing === null) return;
    if ((this.graph.getNode(editing.nodeId) ?? null) === null) return;

    const texts = new Map((this.spec?.texts ?? []).map((text) => [text.id, text]));
    for (const [portId, value] of editing.before) {
      const text = texts.get(portId);
      if (text !== undefined) this.writeText(editing.nodeId, text, String(value));
      else this.graph.setInput(editing.nodeId, portId, value);
    }
    for (const [port, refs] of editing.lists) setListRefs(this.graph, editing.nodeId, port, refs);
    this.callbacks.onPreviewChanged(editing.nodeId);
  }

  /** What a text field holds for a node: an input of it, or the name of one of its pieces. */
  private readText(nodeId: NodeId, text: TextSpec): string {
    if (text.names === undefined) return String(this.graph.inputValue(nodeId, text.id) ?? '');
    const piece = piecesOf(this.graph, nodeId).get(text.names);
    const label = piece === undefined ? undefined : this.graph.getNode(piece)?.label;
    // The side's own name is what an empty field means, so it reads as empty.
    return label === undefined || label === text.placeholder ? '' : label;
  }

  /** Writes a text field back where `readText` found it. */
  private writeText(nodeId: NodeId, text: TextSpec, value: string): void {
    if (text.names === undefined) {
      this.graph.setInput(nodeId, text.id, value);
      return;
    }
    const piece = piecesOf(this.graph, nodeId).get(text.names);
    if (piece === undefined) return;
    const name = value.trim() === '' ? defaultPieceName(this.graph, piece) : value.trim();
    if (this.graph.getNode(piece)?.label !== name) this.graph.setLabel(piece, name);
  }

  /**
   * The faces or edges picked, written to the list of the node being edited.
   * An empty list is not written: a shell keeps a face open and a fillet
   * needs an edge, and Done says so rather than leaving the node broken.
   */
  private writeLists(nodeId: NodeId): void {
    const list = listOfNode(this.graph, nodeId);
    const refs = this.pickedRefs();
    if (list === null || refs === null || refs.length === 0) return;
    setListRefs(this.graph, nodeId, list.port, refs);
  }

  /** The faces or edges picked, as the numbers a node's list holds; null when there is no such operand. */
  private pickedRefs(): RefEntry[] | null {
    const spec = this.spec;
    if (spec === null) return null;
    for (const operand of spec.operands) {
      if (operand.type === 'edges') return packEdgeRefs([...(this.edges?.picks.values() ?? [])]);
      if (operand.type === 'face' && operand.many === true) {
        const first = this.chosen.get(operand.id);
        const faces = [...(first?.kind === 'face' ? [first] : []), ...this.moreFaces];
        return faces.flatMap((face) => [face.normal.x, face.normal.y, face.normal.z, face.rank]);
      }
    }
    return null;
  }

  /** Every text field that names a piece, written to the pieces of this node. */
  private writePieceNames(nodeId: NodeId): void {
    for (const text of this.spec?.texts ?? []) {
      if (text.names !== undefined) this.writeText(nodeId, text, this.texts.get(text.id) ?? '');
    }
  }

  /** Leaving without creating: the preview goes back out of the graph. */
  close(): void {
    this.restoreEdit();
    this.dropPreview();
    if (this.captured) {
      this.callbacks.onForget();
      this.captured = false;
    }
    this.finish();
  }

  private finish(): void {
    this.spec = null;
    this.problem = null;
    this.editing = null;
    this.armedOperand = null;
    this.edges = null;
    this.preview = null;
    this.previewSignature = null;
    this.captured = false;
    this.failure = null;
    this.numberFields.clear();
    this.edgeListener?.(null);
    this.element.hidden = true;
    this.element.replaceChildren();
    this.callbacks.onArmedChanged(false);
    this.callbacks.onPreviewChanged(null);
    this.callbacks.onClosed();
  }

  // ------------------------------------------------------------- preview

  /** The feature as it currently stands, already in the graph. */
  get previewNodeId(): NodeId | null {
    return this.preview?.nodeId ?? this.editing?.nodeId ?? null;
  }

  get feature(): FeatureSpec | null {
    return this.spec;
  }

  /** Which node is feeding an operand, for whoever needs to know where it is. */
  operandNode(portId: string): NodeId | null {
    return this.chosen.get(portId)?.nodeId ?? null;
  }

  /** Which body is feeding an operand, for whoever needs its faces or edges. */
  operandBody(portId: string): BodyKey | null {
    const choice = this.chosen.get(portId);
    if (choice === undefined) return null;
    const source = outputPortFor(this.graph, choice.nodeId, 'geometry', choice.port);
    return source === null ? null : bodyKey(source.node, source.port);
  }

  /** The face picked for an operand, when one was picked rather than a node. */
  operandFace(portId: string): PickedFace | null {
    const choice = this.chosen.get(portId);
    return choice === undefined || choice.kind !== 'face'
      ? null
      : { normal: choice.normal, rank: choice.rank };
  }

  numberOf(id: string): number | null {
    return this.numbers.get(id) ?? null;
  }

  /** Set a number from outside, such as a handle dragged in the view. */
  setNumber(id: string, value: number): void {
    if (this.spec === null) return;
    if (this.numbers.get(id) === value) return;

    this.numbers.set(id, value);
    const field = this.numberFields.get(id);
    if (field !== undefined) field.value = String(value);
    this.refreshPreview();
  }

  /** Nodes the preview put in the graph, which are not operands to choose from. */
  /** This feature's own nodes, which a click cannot hand back to it. */
  previewNodes(): Set<NodeId> {
    if (this.editing !== null) return new Set([this.editing.nodeId]);
    return new Set(this.preview === null ? [] : [this.preview.nodeId, ...this.preview.created]);
  }

  private dropPreview(): void {
    const preview = this.preview;
    this.preview = null;
    this.previewSignature = null;
    if (preview === null) return;

    // A feature that spliced itself into the chain took the operand's consumers
    // with it, so taking it back out has to hand them back — which is exactly
    // what healing is. For everything else, which was appended and so has no
    // consumers of its own, healing is a plain removal.
    // Its pieces first, healed, so whatever a splice gave them goes back to
    // the node's own outputs, and from there back where it came from.
    for (const nodeId of preview.created) {
      if (this.graph.getNode(nodeId)?.type === PIECE_TYPE) removeAndHeal(this.graph, nodeId);
    }
    if ((this.graph.getNode(preview.nodeId) ?? null) !== null) {
      removeAndHeal(this.graph, preview.nodeId);
    }
    for (const nodeId of preview.created) {
      if ((this.graph.getNode(nodeId) ?? null) !== null) this.graph.removeNode(nodeId);
    }
    this.callbacks.onPreviewChanged(null);
  }

  /** What the operands add up to. A change here needs the nodes built again. */
  private operandSignature(): string {
    const spec = this.spec;
    if (spec === null) return '';

    const parts: string[] = [spec.id];
    for (const operand of spec.operands) {
      const choice = this.chosen.get(operand.id);
      if (choice === undefined) parts.push(`${operand.id}=`);
      else if (choice.kind === 'copy') {
        const { fx, fy, fz, area } = choice.ref;
        parts.push(`${operand.id}=copy:${choice.nodeId}/${choice.port ?? ''}:${fx},${fy},${fz},${area}`);
      } else if (choice.kind === 'face') {
        const { x, y, z } = choice.normal;
        parts.push(
          `${operand.id}=face:${choice.nodeId}/${choice.port ?? ''}:${choice.rank}:${x},${y},${z}`,
        );
      } else parts.push(`${operand.id}=node:${choice.nodeId}/${choice.port ?? ''}`);
      if (this.takesBodies(operand)) {
        parts.push(`+${this.moreBodies.map((more) => this.choiceKey(more)).join(';')}`);
      } else if (operand.many === true) {
        parts.push(
          `+${this.moreFaces.map((face) => `${face.normal.x},${face.normal.y},${face.normal.z}:${face.rank}`).join(';')}`,
        );
      }
    }
    if (this.edges !== null) {
      parts.push(`edges=${this.edges.nodeId}:${[...this.edges.picks.keys()].sort().join('.')}`);
    }
    return parts.join('|');
  }

  /**
   * Builds, or updates, the feature as it currently stands.
   *
   * The preview is the real thing, standing in the graph already: the same
   * nodes, evaluated by the same worker, drawn by the same viewport. Create
   * keeps it and Cancel takes it back out. Nothing else could be relied on to
   * show what pressing Create would actually do.
   */
  private refreshPreview(): void {
    const spec = this.spec;
    if (spec === null || spec.kind === 'sketch' || spec.kind === 'edit') return;

    // Editing writes to the node itself: there is nothing to build, because
    // what would be built is already there and already on screen.
    const editing = this.editing;
    if (editing !== null) {
      if (!this.captured) {
        this.callbacks.onBeforeChange();
        this.captured = true;
      }
      for (const [portId, value] of this.inputValues()) {
        this.graph.setInput(editing.nodeId, portId, value);
      }
      this.writeLists(editing.nodeId);
      this.writePieceNames(editing.nodeId);
      this.callbacks.onPreviewChanged(editing.nodeId);
      return;
    }

    const ready =
      spec.operands.every((operand) => operand.optional === true || this.chosen.has(operand.id)) &&
      this.hasOneOf(spec);
    if (!ready) {
      this.dropPreview();
      return;
    }

    // Only the numbers moved: the nodes are right, so leave them where they are
    // and set the values. Rebuilding on every keystroke would renumber and
    // re-lay-out the graph under the cursor.
    const signature = this.operandSignature();
    if (this.preview !== null && signature === this.previewSignature) {
      for (const [id, value] of this.inputValues()) {
        this.graph.setInput(this.preview.nodeId, id, value);
      }
      this.writePieceNames(this.preview.nodeId);
      this.callbacks.onPreviewChanged(this.preview.nodeId);
      return;
    }

    this.dropPreview();
    if (!this.captured) {
      this.callbacks.onBeforeChange();
      this.captured = true;
    }

    try {
      this.preview = this.buildNodes();
      this.previewSignature = signature;
      this.failure = null;
    } catch (thrown) {
      this.failure = thrown instanceof Error ? thrown.message : String(thrown);
      this.setMessage(this.failure);
    }

    this.callbacks.onPreviewChanged(this.preview?.nodeId ?? null);
  }

  private inputValues(): Array<[string, number | string]> {
    const spec = this.spec;
    if (spec === null) return [];

    const values: Array<[string, number | string]> = [];
    for (const number of spec.numbers) values.push([number.id, this.numbers.get(number.id) ?? number.value]);
    for (const choice of spec.choices ?? []) {
      values.push([choice.id, this.choices.get(choice.id) ?? choice.value]);
    }
    for (const text of spec.texts ?? []) {
      if (text.names === undefined) values.push([text.id, this.texts.get(text.id) ?? '']);
    }
    return values;
  }

  /**
   * Feed a viewport or graph selection into the armed slot. A planar face
   * standing in for a plane becomes a face reference; anything else is taken as
   * the node itself.
   */
  offerPick(
    nodeId: NodeId,
    face: PickedFace | null,
    port?: PortId,
    /** Where a face of a solid was clicked, for an operand that copies faces off. */
    solidFace?: FaceRef,
  ): boolean {
    const spec = this.spec;
    const armed = this.armedOperand;
    if (spec === null || armed === null) return false;

    // The preview is this feature's own output; feeding it back in would be a
    // cycle, and clicking it is what happens when it covers what you meant.
    if (this.previewNodes().has(nodeId)) {
      this.setMessage('That is this feature\u2019s own preview');
      return false;
    }

    const operand = spec.operands.find((candidate) => candidate.id === armed);
    if (operand === undefined) return false;

    if (operand.type === 'face') {
      if (face === null) {
        this.setMessage('Click a flat face of a solid');
        return false;
      }
      if (this.offSource(armed, nodeId, port)) return false;
      if (outputPortFor(this.graph, nodeId, 'geometry') === null) {
        this.setMessage('That face is not on a solid');
        return false;
      }
      const current = this.chosen.get(armed);
      if (operand.many === true && current?.kind === 'face') {
        if (current.nodeId !== nodeId || current.port !== port) {
          this.setMessage('All the faces have to be on one body');
          return false;
        }
        const same = (a: PickedFace): boolean =>
          a.rank === face.rank &&
          Math.abs(a.normal.x - face.normal.x) < 1e-6 &&
          Math.abs(a.normal.y - face.normal.y) < 1e-6 &&
          Math.abs(a.normal.z - face.normal.z) < 1e-6;
        // A set, as picked edges are: clicking one already in it takes it out.
        if (same(current)) {
          const next = this.moreFaces.shift();
          if (next === undefined) this.chosen.delete(armed);
          else this.chosen.set(armed, { ...current, normal: next.normal, rank: next.rank });
        } else {
          const at = this.moreFaces.findIndex(same);
          if (at >= 0) this.moreFaces.splice(at, 1);
          else this.moreFaces.push({ normal: face.normal, rank: face.rank });
        }
        this.render();
        this.refreshPreview();
        return true;
      }
      this.chosen.set(armed, { kind: 'face', nodeId, port, normal: face.normal, rank: face.rank });
      if (operand.many === true) {
        // Stay armed: there may be more faces to come.
        this.render();
        this.refreshPreview();
        return true;
      }
      this.advance();
      return true;
    }

    if (this.takesBodies(operand)) {
      let choice: OperandChoice;
      if (operand.copiesFace === true && solidFace !== undefined) {
        choice = { kind: 'copy', nodeId, port, ref: { ...solidFace } };
      } else if (outputPortFor(this.graph, nodeId, operand.type, port) !== null) {
        choice = { kind: 'node', nodeId, port };
      } else {
        this.setMessage(`That node has no ${operand.type} output`);
        return false;
      }
      // A set, as picked faces are: clicking one already in it takes it out.
      const all = [...(this.chosen.has(armed) ? [this.chosen.get(armed)!] : []), ...this.moreBodies];
      const key = this.choiceKey(choice);
      const at = all.findIndex((other) => this.choiceKey(other) === key);
      if (at >= 0) all.splice(at, 1);
      else all.push(choice);
      const [first, ...rest] = all;
      if (first === undefined) this.chosen.delete(armed);
      else this.chosen.set(armed, first);
      this.moreBodies = rest;
      // Stay armed: there may be more to come.
      this.render();
      this.refreshPreview();
      return true;
    }

    if (operand.type === 'plane' && face !== null) {
      this.chosen.set(armed, { kind: 'face', nodeId, port, normal: face.normal, rank: face.rank });
      this.advance();
      return true;
    }

    if (operand.copiesFace === true && solidFace !== undefined) {
      this.chosen.set(armed, { kind: 'copy', nodeId, port, ref: { ...solidFace } });
      this.advance();
      return true;
    }

    if (outputPortFor(this.graph, nodeId, operand.type) === null) {
      this.setMessage(
        operand.type === 'plane'
          ? 'Pick a flat face, or a plane node'
          : `That node has no ${operand.type} output`,
      );
      return false;
    }

    this.chosen.set(armed, { kind: 'node', nodeId, port });
    if (this.isAutomatic && armed === 'target') {
      const source = outputPortFor(this.graph, nodeId, 'geometry', port);
      this.stipulated.target = source === null ? null : bodyKey(source.node, source.port);
    }
    this.advance();
    return true;
  }

  /**
   * Refuses a pick off any body but the one a feature being edited was built
   * on: what it is built on is changed in the graph, not here.
   */
  private offSource(operandId: string, nodeId: NodeId, port?: PortId): boolean {
    const source = this.editing?.sources.get(operandId);
    if (source === undefined) return false;
    const same =
      source.nodeId === nodeId &&
      (source.port === undefined || port === undefined || source.port === port);
    if (!same) this.setMessage('Pick on the body this was built on; rewire it in the graph to change that');
    return !same;
  }

  /** Clicking an edge adds it; clicking it again takes it back out. */
  offerEdge(nodeId: NodeId, edge: PickedEdge, port?: PortId): boolean {
    const spec = this.spec;
    const armed = this.armedOperand;
    if (spec === null || armed === null) return false;
    if (spec.operands.find((candidate) => candidate.id === armed)?.type !== 'edges') return false;
    if (this.previewNodes().has(nodeId)) {
      this.setMessage('That is this feature\u2019s own preview');
      return false;
    }

    if (outputPortFor(this.graph, nodeId, 'geometry') === null) {
      this.setMessage('That edge is not on a solid');
      return false;
    }
    if (this.offSource(armed, nodeId, port)) return false;

    if (this.edges !== null && (this.edges.nodeId !== nodeId || this.edges.port !== port)) {
      this.setMessage('All the edges have to be on one body');
      return false;
    }

    const choice = this.edges ?? { nodeId, port, picks: new Map<number, EdgeRef>() };
    if (choice.picks.has(edge.index)) choice.picks.delete(edge.index);
    else choice.picks.set(edge.index, edge.ref);

    this.edges = choice.picks.size === 0 ? null : choice;
    if (this.edges === null) this.chosen.delete(armed);
    else this.chosen.set(armed, { kind: 'node', nodeId, port });

    this.edgeListener?.(this.edges);
    // Stay armed: picking edges is a set, not a single answer.
    this.render();
    this.refreshPreview();
    return true;
  }

  /** True for a new feature whose operation and target follow the geometry. */
  private get isAutomatic(): boolean {
    return this.spec?.autoOperation === true && this.editing === null;
  }

  /**
   * What the worker should measure for this dialog, if anything: the bare
   * prism of the chosen profile, against every body but this feature's own.
   */
  contactRequest(): ContactRequest | null {
    if (!this.isAutomatic) return null;
    const profile = this.chosen.get('profile');
    const distance = this.numbers.get('distance');
    if (profile === undefined || profile.kind !== 'node') return null;
    if (distance === undefined || distance === 0 || !Number.isFinite(distance)) return null;
    return { profile: profile.nodeId, distance, ignore: [...this.previewNodes()] };
  }

  /** The last answer applied, kept so a hand-made choice can be followed up at once. */
  private lastContact: ContactAnswer | null = null;

  /**
   * Takes the worker's measurement and sets whatever the person has not set.
   *
   * Changing the operation or the target rebuilds the preview, which asks
   * again — and gets the same answer, because the question is about the bare
   * prism and the bodies without it. Nothing is changed the second time, which
   * is what stops this going round.
   */
  applyContact(answer: ContactAnswer): void {
    const request = this.contactRequest();
    if (request === null) return;
    if (answer.profile !== request.profile || answer.distance !== request.distance) return;
    this.lastContact = answer;
    this.reconsider();
  }

  /** Works the defaults out again from the last measurement and what was set by hand. */
  private reconsider(): void {
    const answer = this.lastContact;
    const request = this.contactRequest();
    if (answer === null || request === null || answer.profile !== request.profile) return;

    const decided = defaultExtrude(
      answer,
      this.stipulated,
      (body) => this.isSketchedOn(request.profile, bodyOf(body).node),
      (body) => this.describeBody(body),
    );

    const operation = this.choices.get('operation');
    const target = this.chosen.get('target');
    const currentTarget =
      target?.kind === 'node'
        ? (() => {
            const source = outputPortFor(this.graph, target.nodeId, 'geometry', target.port);
            return source === null ? null : bodyKey(source.node, source.port);
          })()
        : null;
    this.autoReason = decided.reason;
    if (operation === decided.operation && currentTarget === decided.target) {
      this.render();
      return;
    }

    this.choices.set('operation', decided.operation);
    if (decided.target === null) this.chosen.delete('target');
    else {
      const { node, port } = bodyOf(decided.target);
      this.chosen.set('target', { kind: 'node', nodeId: node, port });
    }
    if (this.armedOperand === 'target') {
      this.armedOperand = null;
      this.callbacks.onArmedChanged(false);
    }
    this.render();
    this.refreshPreview();
  }

  /**
   * Whether a body is the one the profile was drawn on, or what that body has
   * since become: the face a sketch sits on, or the body it measures from, may
   * have been filleted or bored since, and the result is still that body.
   */
  private isSketchedOn(profile: NodeId, body: NodeId): boolean {
    const bases: NodeId[] = [];
    const measured = this.graph.incomingEdge(profile, 'body');
    if (measured !== undefined) bases.push(measured.from.node);
    const plane = this.graph.incomingEdge(profile, 'plane');
    if (plane !== undefined && this.graph.getNode(plane.from.node)?.type === 'face.plane') {
      const solid = this.graph.incomingEdge(plane.from.node, 'solid');
      if (solid !== undefined) bases.push(solid.from.node);
    }
    return bases.some((base) => base === body || this.graph.downstreamOf(base).has(body));
  }

  /** Whether at least one of the operands the spec needs one of has been given. */
  private hasOneOf(spec: FeatureSpec): boolean {
    return spec.oneOf === undefined || spec.oneOf.some((id) => this.chosen.has(id));
  }

  private advance(): void {
    this.armedOperand = null;
    this.render();
    this.armNextEmpty();
    this.refreshPreview();
  }

  private armNextEmpty(): void {
    const spec = this.spec;
    if (spec === null) return;
    // An automatic feature fills its optional operands itself, so arming one
    // would only make the next click in the view say something nobody meant.
    // Nor is the other of a pair only one of which is wanted, once one is
    // chosen: a Split given its plane would take the next body clicked as a
    // surface to cut with too, and refuse to have both.
    const settled = (operand: OperandSpec): boolean =>
      spec.oneOf?.includes(operand.id) === true && this.hasOneOf(spec);
    const next = spec.operands.find(
      (operand) =>
        !this.chosen.has(operand.id) &&
        !(this.isAutomatic && operand.optional === true) &&
        !settled(operand),
    );
    this.armedOperand = next?.id ?? null;
    this.render();
    this.callbacks.onArmedChanged(this.armedOperand !== null);
  }

  /** What the message line says: a problem, a prompt to click, or why something was chosen. */
  private fillMessage(message: HTMLElement): void {
    message.textContent = '';
    message.classList.remove('is-problem');
    if (this.autoReason !== null) message.textContent = this.autoReason;
    if (this.problem !== null && !this.awaitsRequired()) {
      message.textContent = this.problem;
      message.classList.add('is-problem');
    } else if (this.armedOperand !== null) {
      const operand = this.spec?.operands.find((candidate) => candidate.id === this.armedOperand);
      if (operand?.type === 'edges') {
        message.textContent = 'Click edges in the view. Click one again to drop it.';
      } else if (operand?.type === 'face') {
        message.textContent =
          operand.many === true
            ? 'Click the faces to leave open. Click one again to drop it.'
            : 'Click the face to leave open.';
      } else if (operand !== undefined && this.takesBodies(operand)) {
        message.textContent =
          operand.copiesFace === true
            ? 'Click surfaces or faces in the view, one after another. Click one again to drop it.'
            : 'Click bodies in the view, one after another. Click one again to drop it.';
      } else if (operand?.type === 'plane') {
        message.textContent = 'Click a flat face in the view, or a plane node below.';
      } else {
        message.textContent = 'Click a body or sketch in the view, or a node below.';
      }
    }
  }

  /** Whether the dialog is waiting for a click on an operand it cannot do without. */
  private awaitsRequired(): boolean {
    if (this.armedOperand === null) return false;
    const operand = this.spec?.operands.find((candidate) => candidate.id === this.armedOperand);
    return operand !== undefined && operand.optional !== true;
  }

  private setMessage(text: string): void {
    if (this.message !== null) this.message.textContent = text;
  }

  /**
   * Why the preview did not build, shown where the person is looking rather
   * than only on a node below — a profile across its axis, a join with no
   * target. Only the message line changes: rebuilding the dialog would take
   * the caret out of a number being typed. A prompt to click a required
   * operand comes first: a failure while one is still missing is for want of
   * it. An optional one stays armed all along, and says nothing about why.
   */
  setProblem(text: string | null): void {
    if (text === this.problem) return;
    this.problem = text;
    if (this.message !== null) this.fillMessage(this.message);
  }

  /**
   * Each body taken, with a button to drop it. Clicking one again in the view
   * drops it too, but only while it can be seen: the preview takes what it
   * sews off screen, as Create would.
   */
  private renderPicks(operand: OperandSpec): HTMLElement {
    const first = this.chosen.get(operand.id);
    const all = [...(first === undefined ? [] : [first]), ...this.moreBodies];
    return this.renderItems(
      all.map((choice, at) => ({
        label: choice.kind === 'copy' ? this.describe(choice) : this.describePort(choice.nodeId, choice.port),
        drop: () => {
          const [head, ...tail] = all.filter((_, index) => index !== at);
          if (head === undefined) this.chosen.delete(operand.id);
          else this.chosen.set(operand.id, head);
          this.moreBodies = tail;
        },
      })),
    );
  }

  /** An operand taking any number of bodies, rather than faces of one. */
  private takesBodies(operand: OperandSpec): boolean {
    return operand.many === true && operand.type !== 'face';
  }

  /** The wires into a node's grown slots for an operand, in slot order. */
  private manyWires(operand: OperandSpec, nodeId: NodeId) {
    return this.graph
      .incomingEdges(nodeId)
      .filter((wire) => slotOf(wire.to.port, operand.id) !== null)
      .sort((a, b) => slotOf(a.to.port, operand.id)! - slotOf(b.to.port, operand.id)!);
  }

  /** What a choice is, as text: the same pick twice gives the same key. */
  private choiceKey(choice: OperandChoice): string {
    // A click in the view names no port where a click in the graph does; the
    // port either answers to is the same body.
    const source = outputPortFor(this.graph, choice.nodeId, 'geometry', choice.port);
    const at = source === null ? `${choice.nodeId}/${choice.port ?? ''}` : `${source.node}/${source.port}`;
    if (choice.kind === 'copy') {
      const { fx, fy, fz, area } = choice.ref;
      return `copy:${at}:${fx.toFixed(4)},${fy.toFixed(4)},${fz.toFixed(4)},${area.toFixed(3)}`;
    }
    if (choice.kind === 'face') return `face:${at}:${choice.rank}`;
    return `node:${at}`;
  }

  private describeNode(nodeId: NodeId): string {
    const node = this.graph.getNode(nodeId);
    return node === undefined || node === null
      ? nodeId
      : (node.label ?? this.graph.registry.require(node.type).label);
  }

  /** A body in words: its node's name, and which of its bodies when it has several. */
  private describeBody(body: BodyKey): string {
    const { node, port } = bodyOf(body);
    return this.describePort(node, port);
  }

  private describePort(nodeId: NodeId, port: PortId | undefined): string {
    const name = this.describeNode(nodeId);
    if (port === undefined || this.graph.getNode(nodeId) === undefined) return name;
    const given = givenName(this.graph, bodyKey(nodeId, port));
    if (given !== null) return given;
    const outputs = this.graph.schemaOf(nodeId).outputs.filter((entry) => entry.type === 'geometry');
    if (outputs.length < 2) return name;
    const label = outputs.find((entry) => entry.id === port)?.label ?? port;
    return `${name} · ${label}`;
  }

  private describe(choice: OperandChoice): string {
    const label = this.describePort(choice.nodeId, choice.port);
    if (choice.kind !== 'face' && this.moreBodies.length > 0) {
      // Faces copied off, every one of them, are faces to whoever clicked them.
      const faces = [choice, ...this.moreBodies].every((each) => each.kind === 'copy');
      return `${this.moreBodies.length + 1} ${faces ? 'faces' : 'bodies'}`;
    }
    if (choice.kind === 'copy') return `Face of ${label}, copied`;
    if (choice.kind === 'face' && this.moreFaces.length > 0) {
      return `${this.moreFaces.length + 1} faces of ${label}`;
    }
    return choice.kind === 'face' ? `Face of ${label} (rank ${choice.rank})` : label;
  }

  /**
   * What an operand is wired to, in words, for a feature being reopened.
   *
   * Editing shows what the node is built on without offering to change it:
   * pointing it at something else means new nodes and moved wires, which is
   * what the graph is for.
   */
  private wiredDescription(operand: OperandSpec, nodeId: NodeId): string {
    if (this.takesBodies(operand)) {
      const wires = this.manyWires(operand, nodeId);
      if (wires.length === 0) return 'unconnected';
      if (wires.length === 1) return this.describePort(wires[0]!.from.node, wires[0]!.from.port);
      return `${wires.length} bodies`;
    }
    const wire = this.graph.incomingEdge(nodeId, operand.id);
    if (wire === undefined) return 'unconnected';
    const body = this.describePort(wire.from.node, wire.from.port);

    if (operand.type === 'edges') {
      const count = edgeRefCount(listRefs(this.graph, nodeId, 'edges'));
      if (count === 0) return `every edge of ${body}`;
      return `${count} edge${count === 1 ? '' : 's'} of ${body}`;
    }

    const choice = this.chosen.get(operand.id);
    return choice !== undefined && choice.kind === 'face'
      ? `Face of ${body} (rank ${choice.rank})`
      : body;
  }

  private renderOperand(operand: OperandSpec): HTMLElement {
    const row = document.createElement('div');
    row.className = 'feature-row';
    if (this.armedOperand === operand.id) row.classList.add('feature-row-armed');

    const label = document.createElement('span');
    label.className = 'feature-label';
    label.textContent = operand.optional === true ? `${operand.label} (opt)` : operand.label;
    if (this.isAutomatic && operand.id === 'target' && this.stipulated.target === undefined) {
      label.textContent = `${operand.label} (auto)`;
      label.title = 'Chosen from what the extrusion meets. Pick one to choose it yourself.';
    }
    row.append(label);

    const editing = this.editing;
    // Faces and edges are the feature's own, so they are picked again here;
    // what it is built on is wires, moved in the graph.
    const ownList = operand.type === 'edges' || (operand.type === 'face' && operand.many === true);
    if (editing !== null && !ownList) {
      const chip = document.createElement('span');
      chip.className = 'feature-chip';
      chip.textContent = this.wiredDescription(operand, editing.nodeId);
      chip.title = 'Rewire this in the graph';
      row.append(chip);
      return row;
    }

    const choice = this.chosen.get(operand.id);

    if (operand.type === 'edges') {
      const chip = document.createElement('span');
      chip.className = 'feature-chip';
      const count = this.edges?.picks.size ?? 0;
      chip.textContent =
        count === 0 ? 'none picked' : `${count} edge${count === 1 ? '' : 's'} of ${this.describeNode(this.edges!.nodeId)}`;
      if (count === 0) chip.classList.add('feature-chip-empty');
      row.append(chip);

      if (count > 0) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'feature-pick';
        clear.textContent = 'clear';
        clear.addEventListener('click', () => {
          this.edges = null;
          this.chosen.delete(operand.id);
          this.edgeListener?.(null);
          this.render();
          this.refreshPreview();
        });
        row.append(clear);
      }
      row.append(this.pickButton(operand));
      if (count > 0) row.append(this.renderEdgeList(operand));
      return row;
    }

    if (this.takesBodies(operand)) {
      const chip = document.createElement('span');
      chip.className = 'feature-chip';
      chip.textContent = choice === undefined ? 'none picked' : this.describe(choice);
      if (choice === undefined) chip.classList.add('feature-chip-empty');
      row.append(chip);
      if (choice !== undefined) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'feature-pick';
        clear.textContent = 'clear';
        clear.addEventListener('click', () => {
          this.chosen.delete(operand.id);
          this.moreBodies = [];
          this.armedOperand = operand.id;
          this.render();
          this.callbacks.onArmedChanged(true);
          this.refreshPreview();
        });
        row.append(clear);
      }
      if (this.moreBodies.length > 0) row.append(this.renderPicks(operand));
    } else if (choice?.kind === 'face' || choice?.kind === 'copy' || operand.type === 'face') {
      const chip = document.createElement('span');
      chip.className = 'feature-chip';
      // A face can only come from clicking one, so there is no list to offer.
      chip.textContent = choice === undefined ? 'none picked' : this.describe(choice);
      if (choice === undefined) chip.classList.add('feature-chip-empty');
      row.append(chip);
      if (operand.many === true && choice?.kind === 'face') {
        row.append(this.pickButton(operand), this.renderFaceList(operand));
        return row;
      }
    } else {
      const select = document.createElement('select');
      select.className = 'feature-select';

      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = '—';
      select.append(empty);

      for (const candidate of candidatesFor(this.graph, operand.type, this.previewNodes())) {
        const option = document.createElement('option');
        // Valued by node and port, so each half of a split is its own entry.
        option.value = bodyKey(candidate.nodeId, candidate.port);
        option.textContent = candidate.label;
        select.append(option);
      }

      const current =
        choice === undefined
          ? null
          : outputPortFor(this.graph, choice.nodeId, operand.type, choice.port);
      select.value = current === null ? '' : bodyKey(current.node, current.port);
      select.addEventListener('change', () => {
        const value = select.value === '' ? null : (select.value as BodyKey);
        if (value === null) this.chosen.delete(operand.id);
        else {
          const { node, port } = bodyOf(value);
          this.chosen.set(operand.id, { kind: 'node', nodeId: node, port });
        }
        if (this.isAutomatic && operand.id === 'target') {
          this.stipulated.target = value;
          this.reconsider();
        }
        this.advance();
      });
      row.append(select);
    }

    row.append(this.pickButton(operand));
    return row;
  }

  /** Arms the operand, or disarms it when it is already armed. */
  private pickButton(operand: OperandSpec): HTMLButtonElement {
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'feature-pick';
    pick.textContent = this.armedOperand === operand.id ? 'picking…' : 'pick';
    pick.addEventListener('click', () => {
      if (this.armedOperand === operand.id) {
        this.armedOperand = null;
      } else {
        // Several are added to, not replaced: `clear` and each one's × are
        // how they are taken away. One of a kind is picked afresh.
        const several = operand.many === true || operand.type === 'edges';
        if (!several) this.chosen.delete(operand.id);
        this.armedOperand = operand.id;
      }
      this.render();
      this.callbacks.onArmedChanged(this.armedOperand !== null);
    });
    return pick;
  }

  /** A row of picked things, each with a × that drops it. */
  private renderItems(
    items: readonly { label: string; title?: string; drop: () => void; hover?: () => void }[],
  ): HTMLElement {
    const list = document.createElement('div');
    list.className = 'feature-picks';
    for (const item of items) {
      const entry = document.createElement('span');
      entry.className = 'feature-picked';
      const name = document.createElement('span');
      name.textContent = item.label;
      if (item.title !== undefined) entry.title = item.title;
      const drop = document.createElement('button');
      drop.type = 'button';
      drop.className = 'feature-drop';
      drop.textContent = '\u00d7';
      drop.title = 'Drop this one';
      drop.addEventListener('click', () => {
        item.drop();
        this.render();
        this.refreshPreview();
      });
      entry.append(name, drop);
      if (item.hover !== undefined) {
        const hover = item.hover;
        entry.addEventListener('mouseenter', hover);
        entry.addEventListener('mouseleave', () => this.callbacks.onEdgeHover?.(null));
      }
      list.append(entry);
    }
    return list;
  }

  /** The faces of a several-face operand, one entry each. */
  private renderFaceList(operand: OperandSpec): HTMLElement {
    const first = this.chosen.get(operand.id);
    if (first?.kind !== 'face') return this.renderItems([]);
    const faces: PickedFace[] = [first, ...this.moreFaces];
    return this.renderItems(
      faces.map((face, at) => ({
        label: describeFace(face),
        drop: () => {
          const rest = faces.filter((_, index) => index !== at);
          const [head, ...tail] = rest;
          if (head === undefined) this.chosen.delete(operand.id);
          else this.chosen.set(operand.id, { ...first, normal: head.normal, rank: head.rank });
          this.moreFaces = tail;
        },
      })),
    );
  }

  /** The picked edges, one entry each. */
  private renderEdgeList(operand: OperandSpec): HTMLElement {
    const edges = this.edges;
    if (edges === null) return this.renderItems([]);
    const source = outputPortFor(this.graph, edges.nodeId, 'geometry', edges.port);
    const body = source === null ? null : bodyKey(source.node, source.port);
    // Edges of one body often read alike; pointing at an entry lights its edge.
    this.callbacks.onEdgeHover?.(null);
    return this.renderItems(
      [...edges.picks].map(([key, ref], at) => ({
        label: `${at + 1} · ${describeEdge(ref)}` + (key < 0 && this.edgesPlaced ? ' (not found)' : ''),
        ...(key >= 0 && body !== null
          ? { hover: () => this.callbacks.onEdgeHover?.({ body, index: key }) }
          : {}),
        ...(key < 0 && this.edgesPlaced
          ? { title: 'No longer on the body: dropping it lets the feature build again' }
          : {}),
        drop: () => {
          edges.picks.delete(key);
          if (edges.picks.size === 0) {
            this.edges = null;
            this.chosen.delete(operand.id);
          }
          this.edgeListener?.(this.edges);
        },
      })),
    );
  }

  private render(): void {
    const spec = this.spec;
    if (spec === null) return;
    this.callbacks.onPicksChanged?.();

    this.element.hidden = false;
    this.element.replaceChildren();
    this.numberFields.clear();

    const title = document.createElement('div');
    title.className = 'feature-title';
    title.textContent = this.editing === null ? spec.label : `Edit ${spec.label}`;
    this.element.append(title);

    for (const operand of spec.operands) this.element.append(this.renderOperand(operand));

    for (const choice of spec.choices ?? []) {
      const row = document.createElement('div');
      row.className = 'feature-row';

      const label = document.createElement('span');
      label.className = 'feature-label';
      label.textContent = choice.label;
      const automatic =
        this.isAutomatic && choice.id === 'operation' && this.stipulated.operation === undefined;
      if (automatic) {
        label.textContent = `${choice.label} (auto)`;
        label.title = 'Chosen from what the extrusion meets. Choose one to set it yourself.';
      }

      const select = document.createElement('select');
      select.className = 'feature-select';
      for (const option of choice.options) {
        const item = document.createElement('option');
        item.value = option;
        item.textContent = option;
        select.append(item);
      }
      select.value = this.choices.get(choice.id) ?? choice.value;
      select.addEventListener('change', () => {
        this.choices.set(choice.id, select.value);
        if (this.isAutomatic && choice.id === 'operation') {
          this.stipulated.operation = select.value;
          this.reconsider();
          this.render();
        }
        this.refreshPreview();
      });

      row.append(label, select);
      this.element.append(row);
    }

    for (const number of spec.numbers) {
      const row = document.createElement('div');
      row.className = 'feature-row';

      const label = document.createElement('span');
      label.className = 'feature-label';
      label.textContent = number.label;

      const field = document.createElement('input');
      field.type = 'number';
      field.className = 'feature-number';
      field.value = String(this.numbers.get(number.id) ?? number.value);
      field.addEventListener('input', () => {
        const parsed = Number(field.value);
        if (Number.isNaN(parsed)) return;
        this.numbers.set(number.id, parsed);
        this.refreshPreview();
      });
      this.numberFields.set(number.id, field);

      row.append(label, field);
      this.element.append(row);
    }

    for (const text of spec.texts ?? []) {
      const row = document.createElement('div');
      row.className = 'feature-row';

      const label = document.createElement('span');
      label.className = 'feature-label';
      label.textContent = text.label;

      const field = document.createElement('input');
      field.type = 'text';
      field.className = 'feature-text';
      field.placeholder = text.placeholder ?? '';
      field.value = this.texts.get(text.id) ?? '';
      field.addEventListener('input', () => {
        this.texts.set(text.id, field.value);
        // Cosmetic on the node: the preview takes the name without a rebuild.
        this.refreshPreview();
      });

      row.append(label, field);
      this.element.append(row);
    }

    const message = document.createElement('div');
    message.className = 'feature-message';
    this.fillMessage(message);
    this.message = message;
    this.element.append(message);

    const actions = document.createElement('div');
    actions.className = 'feature-actions';

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'tool-button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => this.close());

    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'tool-button tool-primary';
    // Nothing is created by an edit: what the button ends is the editing.
    create.textContent = this.editing === null ? 'Create' : 'Done';
    create.addEventListener('click', () => this.commit());

    actions.append(cancel, create);
    this.element.append(actions);
  }

  /** Face references become a face.plane node, which is why they stay editable. */
  private resolveChoice(
    choice: OperandChoice,
    operand: OperandSpec,
    created: NodeId[],
  ): PortRef {
    if (choice.kind === 'node') {
      if (operand.type === 'face') throw new Error(`${operand.label} must be a picked face`);
      const port = outputPortFor(this.graph, choice.nodeId, operand.type, choice.port);
      if (port === null) throw new Error(`${operand.label} is not a ${operand.type}`);
      return port;
    }
    if (choice.kind === 'copy') {
      // The face comes off as a sheet of its own, in a node of its own, so the
      // graph says what was done and the copy can be pointed elsewhere later.
      const source = outputPortFor(this.graph, choice.nodeId, 'geometry', choice.port);
      if (source === null) throw new Error(`${operand.label} is not on a body`);
      const copy = this.graph.addNode('surface.copyface', { inputs: { ...choice.ref } });
      created.push(copy.id);
      this.graph.connect(source, { node: copy.id, port: 'solid' });
      placeDownstream(this.graph, copy.id);
      return { node: copy.id, port: 'surface' };
    }
    return resolvePlaneSource(this.graph, choice, created);
  }

  /**
   * Puts the feature in the graph: the node itself, plus whatever it needs
   * alongside it — a node holding a set of picked edges, or one holding a face
   * reference. Anything created is rolled back if a later step fails.
   */
  private buildNodes(): { nodeId: NodeId; created: NodeId[] } {
    const spec = this.spec;
    if (spec === null) throw new Error('Nothing to build');

    const created: NodeId[] = [];

    try {
      const numbers: Record<string, Value> = Object.fromEntries(this.inputValues());

      const operands: Record<string, PortRef> = {};
      for (const operand of spec.operands) {
        const choice = this.chosen.get(operand.id);
        if (choice === undefined) continue;

        // Picked edges wire the body they sit on, plus a node holding the set.
        if (operand.type === 'edges') {
          const picked = this.edges;
          if (picked === null || picked.picks.size === 0) {
            throw new Error(`${operand.label}: pick at least one edge`);
          }
          const source = outputPortFor(this.graph, picked.nodeId, 'geometry', picked.port);
          if (source === null) throw new Error(`${operand.label} is not on a solid`);

          operands[operand.id] = source;
          // Held by the feature itself, not a node beside it: the node is only
          // brought out when asked for (`src/core/lists.ts`).
          numbers.edges = packEdgeRefs([...picked.picks.values()]);
          continue;
        }

        // A picked face wires the body it belongs to and writes its own selector.
        if (operand.type === 'face') {
          if (choice.kind !== 'face') throw new Error(`${operand.label} must be a picked face`);
          const source = outputPortFor(this.graph, choice.nodeId, 'geometry', choice.port);
          if (source === null) throw new Error(`${operand.label} is not on a solid`);

          operands[operand.id] = source;
          numbers.nx = choice.normal.x;
          numbers.ny = choice.normal.y;
          numbers.nz = choice.normal.z;
          numbers.rank = choice.rank;
          if (operand.many === true) {
            numbers.faces = this.moreFaces.flatMap((face) => [
              face.normal.x,
              face.normal.y,
              face.normal.z,
              face.rank,
            ]);
          }
          continue;
        }

        if (this.takesBodies(operand)) {
          for (const [at, each] of [choice, ...this.moreBodies].entries()) {
            const port = slotPort(this.graph, spec.nodeType, operand.id, at + 1);
            operands[port] = this.resolveChoice(each, operand, created);
          }
          continue;
        }

        operands[operand.id] = this.resolveChoice(choice, operand, created);
      }

      const nodeId = buildFeature(this.graph, spec, operands, numbers, this.spliceAt);
      // A node making several bodies hands each on through a piece of its own,
      // named as the fields here name them.
      const names: Record<string, string> = {};
      for (const text of spec.texts ?? []) {
        if (text.names !== undefined) names[text.names] = this.texts.get(text.id) ?? '';
      }
      created.push(...addPieces(this.graph, nodeId, names));
      return { nodeId, created };
    } catch (thrown) {
      for (const nodeId of created.reverse()) this.graph.removeNode(nodeId);
      throw thrown;
    }
  }

  private commit(): void {
    const spec = this.spec;
    if (spec === null) return;

    // An edit has nothing to check and nothing to build: the values are already
    // on the node. Keeping them is a matter of not putting the old ones back.
    const editing = this.editing;
    if (editing !== null) {
      const refs = this.pickedRefs();
      if (refs !== null && refs.length === 0) {
        const operand = spec.operands.find((each) => each.type === 'edges' || each.type === 'face');
        this.setMessage(operand?.type === 'edges' ? 'Pick at least one edge' : 'Pick at least one face');
        return;
      }
      this.editing = null;
      this.captured = false;
      this.finish();
      this.callbacks.onCommit(editing.nodeId, false);
      return;
    }

    for (const operand of spec.operands) {
      if (this.chosen.has(operand.id) || operand.optional === true) continue;
      this.setMessage(`${operand.label} is required`);
      return;
    }
    if (!this.hasOneOf(spec)) {
      const labels = (spec.oneOf ?? []).map(
        (id) => spec.operands.find((operand) => operand.id === id)?.label ?? id,
      );
      this.setMessage(`Choose a ${labels.join(' or a ').toLowerCase()}`);
      return;
    }

    // A sketch feature creates nothing yet: drawing decides what gets built.
    if (spec.kind === 'sketch') {
      const choice = this.chosen.get(spec.operands[0]?.id ?? '');
      if (choice === undefined || choice.kind === 'copy') {
        this.setMessage('Pick a plane or a flat face');
        return;
      }
      this.close();
      this.callbacks.onSketch(choice);
      return;
    }

    // Create keeps what is already on screen. The preview was built the same
    // way this used to build on Create, so there is nothing left to do but
    // stop calling it a preview.
    this.refreshPreview();
    const preview = this.preview;
    if (preview === null) {
      this.setMessage(this.failure ?? 'There is nothing to create yet');
      return;
    }

    const nodeId = preview.nodeId;
    this.preview = null;
    this.captured = false;
    this.finish();
    this.callbacks.onCommit(nodeId, true);
  }
}

/** Which way a face looks, in words: an axis where it is one. */
function describeFace(face: PickedFace): string {
  return `Facing ${describeDirection(face.normal)} (rank ${face.rank})`;
}

/** An edge by its length, and its direction where it is straight. */
function describeEdge(ref: EdgeRef): string {
  const length = `${Number(ref.length.toFixed(2))} mm`;
  const { x, y, z } = ref.direction;
  if (Math.hypot(x, y, z) < 1e-9) return `Curve, ${length}`;
  // Either way along an axis is the same line.
  return `${length} along ${describeDirection(ref.direction).replace(/^[+−-]/, '')}`;
}

function describeDirection(v: Vec3): string {
  const axes: Array<[string, number]> = [
    ['X', v.x],
    ['Y', v.y],
    ['Z', v.z],
  ];
  const along = axes.find(([, value]) => Math.abs(Math.abs(value) - 1) < 1e-6);
  if (along !== undefined) return `${along[1] > 0 ? '+' : '−'}${along[0]}`;
  const round = (value: number): string => String(Number(value.toFixed(2)));
  return `(${round(v.x)}, ${round(v.y)}, ${round(v.z)})`;
}
