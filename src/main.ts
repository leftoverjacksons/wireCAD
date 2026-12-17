import './styles.css';
import { colourOf, setBodyColour } from './core/appearance.js';
import { bodiesOf, originOf, renameBody } from './core/bodies.js';
import { absentAt } from './core/display.js';
import { bodyKey, bodyOf, nodeOfBody, type BodyKey } from './core/body.js';
import { documentToText, parseDocument } from './core/document.js';
import { Graph } from './core/graph.js';
import { spliceAfter } from './core/rewire.js';
import { History } from './core/history.js';
import { NodeRegistry } from './core/registry.js';
import type { GraphNode, NodeId, NodeSchema, PlaneValue, PortId, Vec3 } from './core/types.js';
import { WORLD_XY, makePlane, pointOnPlane } from './geometry/plane.js';
import { faceSchemas, matchingFaces } from './nodes/face.js';
import { mathNodes } from './nodes/math.js';
import { constrainedSchemas } from './nodes/constrained.js';
import { edgeSchemas, matchEdgeRefs, pickedEdgeRef, unpackEdgeRefs } from './nodes/edges.js';
import type { FaceRef } from './nodes/faceref.js';
import { modifySchemas } from './nodes/modify.js';
import { mirrorSchemas } from './nodes/mirror.js';
import { patternSchemas } from './nodes/pattern.js';
import { revolveSchemas } from './nodes/revolve.js';
import { splitSchemas } from './nodes/split.js';
import { surfaceSchemas } from './nodes/surface.js';
import { planeNodes } from './nodes/plane.js';
import { geometrySchemas } from './nodes/solid.js';
import { installDriverScrollFilter, type ScrollVerdict } from './input/driver-scroll.js';
import { InputRecorder } from './input/recorder.js';
import { SpaceMouse } from './input/spacemouse-hid.js';
import { FeatureDialog } from './ui/feature-dialog.js';
import type { PickedFace } from './ui/feature-dialog.js';
import type { FeatureSpec, PlaneChoice } from './ui/features.js';
import {
  bodyFor,
  createSketchNode,
  originPlaneNode,
  placeDownstream,
  specForNode,
  tabs,
} from './ui/features.js';
import {
  download,
  keepRejected,
  pickFile,
  readAutosave,
  readRejected,
  timestampedName,
  writeAutosave,
} from './ui/file-io.js';
import { hash64 as hashText } from './core/hash.js';
import { LibraryPanel, type OpenDesign } from './ui/library-panel.js';
import { nameOf } from './library/library.js';
import type { MenuItem } from './ui/menu.js';
import { showMenu } from './ui/menu.js';
import { NodeEditor } from './ui/node-editor.js';
import { EditorWindow, type EditorWindowKind } from './ui/editor-window.js';
import type { NodeMenuAction } from './ui/node-menu.js';
import { drawsPlane, nodeMenu } from './ui/node-menu.js';
import { SketchSession } from './ui/sketch-session.js';
import { pickColour } from './ui/colour-picker.js';
import { StructurePanel, type StructureEntry } from './ui/structure.js';
import { PIECE_TYPE, ensurePieces } from './core/pieces.js';
import { foldAllLists } from './core/lists.js';
import { LiveLayout } from './ui/live-layout.js';
import { unitOfGroup } from './ui/rollup.js';
import { actionGlyph, brandMark } from './ui/icons.js';
import { buildStarterModel } from './ui/starter.js';
import { Toolbar } from './ui/toolbar.js';
import type { FaceHit, GhostMode } from './viewport.js';
import { Viewport } from './viewport.js';
import type {
  ExportFormat,
  MainToWorker,
  MeshPayload,
  NodeReport,
  WorkerToMain,
} from './worker/protocol.js';

const registry = new NodeRegistry<NodeSchema>();
registry.registerAll(mathNodes);
registry.registerAll(planeNodes);
registry.registerAll(geometrySchemas);
registry.registerAll(faceSchemas);
registry.registerAll(modifySchemas);
registry.registerAll(splitSchemas);
registry.registerAll(mirrorSchemas);
registry.registerAll(patternSchemas);
registry.registerAll(revolveSchemas);
registry.registerAll(surfaceSchemas);
registry.registerAll(edgeSchemas);
registry.registerAll(constrainedSchemas);

const graph = new Graph(registry);

// Prefer whatever the last session left behind over the starter model.
const autosaved = readAutosave();
let restoredFromAutosave = false;
/** Why the last session would not reopen, if it would not. */
let autosaveProblem: string | null = null;

if (autosaved !== null) {
  try {
    graph.restore(parseDocument(autosaved));
    // Saved before a split's halves were pieces of their own: they become so.
    ensurePieces(graph);
    // Saved when every fillet came with an Edge Selection node beside it.
    foldAllLists(graph);
    restoredFromAutosave = true;
  } catch (thrown) {
    // Say why, and keep the document: the next autosave is moments away and
    // would otherwise write over the only copy of somebody's session.
    autosaveProblem = thrown instanceof Error ? thrown.message : String(thrown);
    keepRejected(autosaved);
  }
}
if (!restoredFromAutosave) buildStarterModel(graph);

const viewportEl = document.getElementById('viewport')!;
const viewport = new Viewport(viewportEl);
const statsEl = document.getElementById('stats')!;
document.getElementById('brand-mark')?.replaceWith(brandMark());
const statusEl = document.getElementById('kernel-status')!;
const controls = document.getElementById('controls')!;
/**
 * What the design is made of. Clicking a body there means what clicking it in
 * the view means: it selects that body, or feeds a dialog waiting for one.
 */
const structure = new StructurePanel(
  document.getElementById('structure')!,
  (body) => {
    const { node, port } = bodyOf(body);
    applySelection(node, true, null, port);
  },
  (body, clientX, clientY) => openStructureMenu(body, clientX, clientY),
  (origin, name) => {
    history.capture();
    renameBody(graph, origin, name);
    requestSolve();
  },
  (body, clientX, clientY) => chooseColour(body, clientX, clientY),
);

/** The bodies the Structure panel lists, each with its colour. */
function structureEntries(): StructureEntry[] {
  return bodiesOf(graph, rolledBackTo).map((entry) => ({ ...entry, colour: colourOf(graph, entry.body) }));
}

/**
 * Opens the colour picker for a body, here on the page. The body takes each
 * colour as it is picked; the first is where undo goes back to, so a whole
 * session in the picker is one step.
 */
function chooseColour(body: BodyKey, clientX: number, clientY: number): void {
  const origin = originOf(graph, body);
  let captured = false;
  pickColour(document, clientX, clientY, colourOf(graph, body), (colour) => {
    if (graph.getNode(bodyOf(origin).node) === undefined) return;
    if (!captured) {
      history.capture();
      captured = true;
    }
    setBodyColour(graph, origin, colour);
  });
}

/**
 * What a menu offers for a body's colour: to choose one, and, where one was
 * given to this body itself, to hand it back.
 */
function colourItems(body: BodyKey): MenuItem[] {
  const origin = originOf(graph, body);
  const items: MenuItem[] = [{ action: 'colour', label: 'Colour…', detail: 'how this body looks' }];
  const born = graph.getNode(bodyOf(origin).node);
  if (born?.appearance !== undefined) {
    const piece = born.type === PIECE_TYPE;
    items.push({
      action: 'colour-default',
      label: 'Default colour',
      detail: piece ? 'as what it was cut from' : 'orange, as a body starts',
    });
  }
  return items;
}

/** Runs a colour entry from a menu; false when the action is not one. */
function runColourAction(action: string, body: BodyKey, clientX: number, clientY: number): boolean {
  if (action === 'colour') {
    chooseColour(body, clientX, clientY);
    return true;
  }
  if (action === 'colour-default') {
    history.capture();
    setBodyColour(graph, originOf(graph, body), undefined);
    return true;
  }
  return false;
}

/** What a right-click in the Structure panel offers: a body, or the whole design. */
let closeStructureMenu: () => void = () => undefined;
function openStructureMenu(body: BodyKey | null, clientX: number, clientY: number): void {
  closeStructureMenu();
  const all = structure.bodies();
  const name = (key: BodyKey): string =>
    document.querySelector(`#structure .structure-row[data-body="${key}"] .structure-name`)?.textContent ?? 'Body';
  const targets = body === null ? all : [body];
  const what = body === null ? `all ${all.length} bod${all.length === 1 ? 'y' : 'ies'}` : 'this body';
  const empty = targets.length === 0 ? 'Nothing in the design to export yet' : undefined;
  // A body's row hides and shows it as its node's eye does, by the same
  // entries the node's own menu offers.
  const node = body === null ? null : nodeOfBody(body);
  const visibility =
    node === null || graph.getNode(node) === undefined
      ? []
      : nodeMenu(graph, node, {
          editable: false,
          shown: visibleNodes().includes(node),
          rolledBackTo,
        }).filter((item) => item.action === 'hide' || item.action === 'show' || item.action === 'auto');
  closeStructureMenu = showMenu(document.body, {
    title: body === null ? 'The design' : name(body),
    items: [
      ...visibility,
      ...(body === null
        ? []
        : colourItems(body).map((item, index) =>
            index === 0 && visibility.length > 0 ? { ...item, divide: true } : item,
          )),
      {
        ...(empty === undefined
          ? { action: 'export-stl', label: 'Export STL', detail: `${what}, for printing` }
          : { action: 'export-stl', label: 'Export STL', refusal: empty }),
        divide: visibility.length > 0,
      },
      empty === undefined
        ? { action: 'export-step', label: 'Export STEP', detail: `${what}, for other CAD` }
        : { action: 'export-step', label: 'Export STEP', refusal: empty },
    ],
    clientX,
    clientY,
    onChoose: (action) => {
      if (body !== null && runColourAction(action, body, clientX, clientY)) return;
      if (action === 'export-stl' || action === 'export-step') {
        exportBodies(targets, action === 'export-stl' ? 'stl' : 'step');
        return;
      }
      if (node !== null) editor.runMenuAction(node, action as NodeMenuAction);
    },
  });
}

let selected: NodeId | null = null;
/**
 * Which of the selected node's bodies was clicked, when one was. Selecting a
 * node in the graph selects everything it made; clicking half of a split in
 * the view selects that half.
 */
let selectedPort: PortId | undefined;
const history = new History(graph);

/**
 * The point in the history the view is looking at, if it is looking back.
 *
 * Not a document edit and not a rebuild: every node's output already exists
 * after a solve, so this only says that everything downstream of that node is
 * to be treated as absent. It is session state rather than part of the
 * document, because a saved file should open on the model, not on the middle of
 * somebody's afternoon.
 */
let rolledBackTo: NodeId | null = null;
/**
 * Where to go back to when the dialog that rolled the view back closes.
 * `undefined` means no dialog is holding the view anywhere.
 */
let markerBeforeDialog: NodeId | null | undefined = undefined;

/**
 * Where the next node made while rolled back goes in the document's order:
 * after the marker, and after whatever was made there since, so a feature
 * built at a point in the history is put at that point in time.
 */
let timelineCursor: NodeId | null = null;
/** Where the view was rolled back to when a sketch was started there. */
let markerBeforeSketch: NodeId | null = null;

/** Dims in the editor what the view treats as not having happened yet. */
function refreshRolledBackNodes(): void {
  editor.setRolledBack(rolledBackTo, rolledBackTo === null ? new Set() : absentAt(graph, rolledBackTo));
}

/** Looks at the model as it was at a node, or stops. */
function setRolledBack(nodeId: NodeId | null): void {
  const marker = nodeId !== null && graph.getNode(nodeId) === undefined ? null : nodeId;
  if (marker === rolledBackTo) return;

  rolledBackTo = marker;
  dialog.setSpliceAt(marker);
  timelineCursor = marker;
  refreshRolledBackNodes();
  statusEl.textContent =
    marker === null
      ? 'looking at the model as it stands'
      : `rolled back to ${graph.getNode(marker)?.label ?? graph.schemaOf(marker).label}` +
        ' — what is built on it is drawn as an outline';
  structure.setBodies(structureEntries());
  requestSolve();
}

// Lays the graph out by its wiring after every change, and glides it there.
const layout = new LiveLayout(graph);

const editor = new NodeEditor(document.getElementById('node-editor')!, graph, {
  onBeforeChange: () => history.capture(),
  onNodeDragged: (nodeId, at) => layout.hold(nodeId, at),
  // A node dragged somewhere is somewhere the person chose; it stays there,
  // and a press that never moved it pins nothing.
  onNodeDropped: (nodeId, moved) => {
    if (moved) graph.setPinned(nodeId, true);
    layout.release(nodeId);
  },
  // A rolled-up group's box is placed like a node, and pinned like one.
  onGroupDragged: (groupId, at) => layout.hold(unitOfGroup(groupId), at),
  onGroupDropped: (groupId, moved) => {
    if (moved) graph.setGroupPinned(groupId, true);
    layout.release(unitOfGroup(groupId));
  },
  targetOf: (unit) => layout.targetOf(unit),
  onDocumentChanged: () => requestSolve(),
  // The editor already holds this selection; only the viewport needs telling.
  onSelectionChanged: (nodeId) => applySelection(nodeId, false),
  // Reopening a feature is the dialogs' business: a sketch goes back to its
  // drawing session, and anything a toolbar dialog built reopens in that dialog
  // on the node itself.
  canEdit: (nodeId) =>
    SketchSession.editable(graph, nodeId) || specForNode(graph, nodeId) !== null,
  onEdit: (nodeId) => {
    applySelection(nodeId, true);
    if (SketchSession.editable(graph, nodeId)) {
      editSketch(nodeId);
      return;
    }

    // The dialog takes the view from here, as it does when a feature is built.
    ghostPin = null;
    edgesPin = null;
    viewport.clearChosenEdges();
    if (!dialog.openOn(nodeId)) {
      statusEl.textContent = 'That node has no dialog to reopen.';
      return;
    }

    // Editing a feature is looking at the moment it was made: what came after
    // it steps out of the way, and what it was made from comes back.
    editPins = dialogOperandNodes();
    markerBeforeDialog = rolledBackTo;
    setRolledBack(nodeId);
    requestSolve();
  },
  onRollBack: (nodeId) => setRolledBack(nodeId),
  onExport: (nodeId, format) => exportBodies(bodiesOfNode(nodeId), format),
});
// Whatever document the page opened with — the starter model, or the last
// session — is laid out before it is first framed.
layout.settle();
editor.frame();

let lastPlanes: Record<NodeId, PlaneValue> = {};
/** The sketches on screen because a dialog is asking for a profile. */
let profilePins: NodeId[] = [];
/**
 * The middle of everything that has been meshed, kept even after a body stops
 * being drawn. A profile is hidden the moment something extrudes it, and that
 * is exactly when a handle needs to know where it was.
 */
const lastCentres = new Map<BodyKey, Vec3>();
let lastReports: NodeReport[] = [];
/**
 * The mesh each visible node currently has. The worker only sends a mesh when
 * it changes, so holding them here is what lets anything ask what is on screen
 * rather than what happened to arrive in the last message.
 */
const lastMeshes = new Map<BodyKey, MeshPayload>();
let solveCount = 0;
let lastVisible: BodyKey[] = [];
/** Of those, the ones drawn only as an outline over a rolled-back view. */
let lastOutlined: BodyKey[] = [];
/**
 * Whether each body is a solid or a sheet, as last solved. Kept for a body that
 * goes off screen, so the Structure panel goes on calling a hidden surface one.
 */
const knownForms = new Map<BodyKey, 'solid' | 'sheet'>();
/** Of those, the ones on screen only because something asked for them. */
let lastPinnedShown = new Set<BodyKey>();

/** Nodes with at least one body on screen. */
function visibleNodes(): NodeId[] {
  return [...new Set(lastVisible.map(nodeOfBody))];
}

/**
 * Where a node's body sits, for an arrow to stand on. The body asked for, or
 * the node's first: a preview or a profile has only one.
 */
function centreOf(nodeId: NodeId, port?: PortId): Vec3 | undefined {
  if (port !== undefined) return lastCentres.get(bodyKey(nodeId, port));
  for (const [key, centre] of lastCentres) if (nodeOfBody(key) === nodeId) return centre;
  return undefined;
}

/**
 * The planes to draw beyond the three at the origin, which are always drawn.
 * A face's plane is left out: the face it lies on stands for it already, and
 * clicking that face gives the same plane.
 */
function designPlanes(): Array<{ nodeId: NodeId; plane: PlaneValue }> {
  const planes: Array<{ nodeId: NodeId; plane: PlaneValue }> = [];
  for (const node of graph.allNodes()) {
    if (!drawsPlane(graph, node.id)) continue;
    if (node.visible === false || node.suppressed === true) continue;
    const plane = lastPlanes[node.id];
    if (plane !== undefined) planes.push({ nodeId: node.id, plane });
  }
  return planes;
}

/** Resolve a plane choice to the plane the graph will actually produce for it. */
function planeValueFor(choice: PlaneChoice): PlaneValue | null {
  if (choice.kind === 'node') return lastPlanes[choice.nodeId] ?? null;

  const body = bodyFor(graph, choice.nodeId, choice.port);
  const faces = body === null ? undefined : viewport.facesOf(body);
  if (faces === undefined) return null;

  // Matched the same way face.plane will, so the preview cannot drift from it.
  const match = matchingFaces(faces, choice.normal)[choice.rank];
  return match === undefined ? null : makePlane(match.face.origin, match.face.normal);
}

const dialog = new FeatureDialog(viewportEl, graph, {
  onBeforeChange: () => history.capture(),
  onForget: () => {
    history.forget();
    refreshHistoryButtons();
  },
  onCommit: (nodeId, created) => {
    // A feature built at a point in the history leaves the view there, on what
    // was just made, so the next one goes in after it.
    if (created && rolledBackTo !== null) setRolledBack(nodeId);
    applySelection(nodeId, true);
    editor.reveal(nodeId);
    requestSolve();
  },
  onClosed: () => {
    viewport.setPickedBodies([]);
    viewport.setBodyPicking(false);
    editPins = [];
    pickedEdges = null;
    viewport.clearChosenEdges();

    // Whatever the dialog was holding the view at, it is not holding it now.
    if (markerBeforeDialog === undefined) {
      requestSolve();
      return;
    }
    const restore = markerBeforeDialog;
    markerBeforeDialog = undefined;
    setRolledBack(restore);
    requestSolve();
  },
  onArmedChanged: (armed) => {
    document.body.classList.toggle('picking', armed);
    viewport.setEdgePicking(armed && dialog.isPickingEdges);
    // Asked for a profile, every sketch that could be one is put on screen,
    // and sketches come first under the pointer.
    const profiles = armed ? dialog.profileCandidates : [];
    viewport.setProfilePicking(profiles.length > 0);
    viewport.setPlanePicking(armed && dialog.armedType === 'plane');
    viewport.setBodyPicking(armed && dialog.wantsBody, dialog.previewNodes());
    refreshFacePickSource();
    if (profiles.join() !== profilePins.join()) {
      profilePins = profiles;
      requestSolve();
    }
  },
  // The preview is in the graph already, so showing it is an ordinary solve.
  onPreviewChanged: (nodeId) => {
    viewport.setBodyPicking(dialog.isArmed && dialog.wantsBody, dialog.previewNodes());
    refreshDragHandle(nodeId);
    requestSolve();
  },
  onSketch: (choice) => startSketch(choice),
  onEdgeHover: (edge) => {
    if (edge === null) {
      viewport.setHoveredEdge(null);
      return;
    }
    const { node, port } = bodyOf(edge.body);
    viewport.setHoveredEdge({ body: edge.body, nodeId: node, portId: port, edgeIndex: edge.index });
  },
  onPicksChanged: () => {
    refreshFacePickSource();
    viewport.setPickedBodies(dialog.pickedBodies);
    viewport.setBodyPicking(dialog.isArmed && dialog.wantsBody, dialog.previewNodes());
  },
});

/**
 * Starts drawing on a plane, however it was chosen — from the dialog, or from a
 * face clicked in the view.
 *
 * A sketch starts as an empty node on that plane and drawing fills it in. There
 * is nothing to commit at the end, because everything drawn has already been
 * written to it.
 */
function startSketch(choice: PlaneChoice): void {
  const plane = planeValueFor(choice);
  if (plane === null) {
    statusEl.textContent = 'That plane has not been solved yet — try again in a moment.';
    return;
  }

  history.capture();
  try {
    const before = rolledBackTo;
    const nodeId = createSketchNode(graph, choice);
    // Drawn at a point in the history, the sketch is the next thing to have
    // happened there; left behind the marker, it would not be on screen.
    if (before !== null) {
      markerBeforeSketch = before;
      setRolledBack(nodeId);
    }
    applySelection(nodeId, true);
    editor.reveal(nodeId);
    document.body.classList.add('sketching');
    sketchSession.enter(nodeId, plane);
    // The body under the sketch is pinned while it is open, so its edges are
    // there to measure from; that is a question for the worker.
    requestSolve();
  } catch (thrown) {
    statusEl.textContent = thrown instanceof Error ? thrown.message : String(thrown);
  }
}

const sketchSession = new SketchSession(viewportEl, graph, viewport, {
  onBeforeChange: () => history.capture(),
  onChanged: () => requestSolve(),
  // The session's tools get a tab of their own while it is open, opened for
  // them, and taken away when the sketch is finished.
  showTools: (groups, finish) => toolbar.showContext('sketch', 'Sketch', groups, finish),
  hideTools: () => toolbar.hideContext(),
  visibleSolids: () =>
    [...lastMeshes.values()].filter((mesh) => mesh.kind !== 'sketch').map((mesh) => mesh.body),
  onExit: () => {
    document.body.classList.remove('sketching');
    // A sketch left empty is taken away, and the view goes back to where it
    // was rather than out of the history altogether.
    if (markerBeforeSketch !== null && graph.getNode(markerBeforeSketch) !== undefined) {
      if (rolledBackTo === null) setRolledBack(markerBeforeSketch);
    }
    markerBeforeSketch = null;
    // Whatever was held on screen for the sketch to measure from can go.
    requestSolve();
    // Leaving a sketch nobody drew in takes the node with it.
    if (selected !== null && (graph.getNode(selected) ?? null) === null) {
      applySelection(null, true);
    }
  },
});

/** Reopen a sketch, on whatever plane it is actually sitting on. */
function editSketch(nodeId: NodeId | null = selected): void {
  if (!SketchSession.editable(graph, nodeId)) {
    statusEl.textContent = 'Select a Sketch node first.';
    return;
  }

  const source = graph.incomingEdge(nodeId!, 'plane');
  const plane = source === undefined ? WORLD_XY : (lastPlanes[source.from.node] ?? null);
  if (plane === null) {
    statusEl.textContent = 'That sketch plane has not been solved yet — try again in a moment.';
    return;
  }

  document.body.classList.add('sketching');
  sketchSession.enter(nodeId!, plane);
  // Reopened, the body it measures from has usually been replaced by whatever
  // the sketch went on to make. It comes back, as its edges, to be clicked.
  requestSolve();
}

/** The middle of a mesh's bounding box, in model units. */
function centreOfMesh(positions: Float32Array): Vec3 | null {
  if (positions.length === 0) return null;

  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis]!;
      low[axis] = Math.min(low[axis]!, value);
      high[axis] = Math.max(high[axis]!, value);
    }
  }
  return { x: (low[0]! + high[0]!) / 2, y: (low[1]! + high[1]!) / 2, z: (low[2]! + high[2]!) / 2 };
}

/** The plane a profile node was drawn on, as the graph currently has it. */
function planeOfProfile(nodeId: NodeId): PlaneValue {
  const source = graph.incomingEdge(nodeId, 'plane');
  const plane = source === undefined ? null : (lastPlanes[source.from.node] ?? null);
  return plane ?? WORLD_XY;
}

/**
 * The smallest a dragged radius or thickness may get. Zero is not a small
 * fillet, it is a failed one, and dragging past it should stop rather than
 * report an error the person did not ask for.
 */
const HANDLE_FLOOR = 0.1;

function unit(vector: Vec3): Vec3 {
  const length = Math.hypot(vector.x, vector.y, vector.z);
  return length < 1e-9 ? { x: 0, y: 0, z: 1 } : {
    x: vector.x / length,
    y: vector.y / length,
    z: vector.z / length,
  };
}

/**
 * One arrow per axis of the move gizmo, in colours from the palette the rest of
 * the interface uses.
 *
 * Not the red-green-blue triad other CAD programs draw: there is nothing red or
 * green anywhere else here, and an arrow in a colour this program uses for
 * nothing would be asking to be read as a warning. Which arrow is which is said
 * by where it points, in a view where the three axes are 120° apart, and by the
 * X, Y and Z fields sitting in the dialog beside them.
 */
const MOVE_AXES: ReadonlyArray<{ port: string; direction: Vec3; colour: number }> = [
  { port: 'dx', direction: { x: 1, y: 0, z: 0 }, colour: 0xff61c6 },
  { port: 'dy', direction: { x: 0, y: 1, z: 0 }, colour: 0xf4ff61 },
  { port: 'dz', direction: { x: 0, y: 0, z: 1 }, colour: 0x5cecff },
];

/**
 * Where the body being moved sat before the move started.
 *
 * The arrows stay anchored there for the life of the dialog and their heads
 * carry the numbers out from it, the way the fillet's one arrow grows with its
 * radius. Following the body instead would move the thing you are holding as
 * you hold it.
 */
let movePivot: Vec3 | null = null;

interface HandleAxis {
  origin: Vec3;
  direction: Vec3;
  port: string;
  minimum?: number;
  stalk?: boolean;
  colour?: number;
}

/**
 * Where a feature's numbers run, and from where.
 *
 * Every number a dialog can drag is a length along some direction the model
 * already has: an extrude travels along its profile's normal, a fillet or
 * chamfer grows outward from the edge it rounds, a shell thickens inward from
 * the face it opens, and a move runs along all three world axes at once. A
 * number with no such direction — there are none left, but there could be —
 * gets no arrow rather than an arbitrary one.
 */
function handleAxes(spec: FeatureSpec, previewNodeId: NodeId): HandleAxis[] {
  if (spec.nodeType === 'solid.move') {
    if (movePivot === null) {
      // The preview *is* the moved body, so where it sat before the move is
      // its centre less however far it has been moved so far. Worked out once,
      // from the first mesh that arrives, and kept.
      const centre = centreOf(previewNodeId);
      if (centre === undefined) return [];
      movePivot = {
        x: centre.x - (dialog.numberOf('dx') ?? 0),
        y: centre.y - (dialog.numberOf('dy') ?? 0),
        z: centre.z - (dialog.numberOf('dz') ?? 0),
      };
    }

    const pivot = movePivot;
    return MOVE_AXES.map((axis) => ({
      origin: pivot,
      direction: axis.direction,
      port: axis.port,
      stalk: true,
      colour: axis.colour,
    }));
  }

  const single = handleAxis(spec, previewNodeId);
  return single === null ? [] : [single];
}

function handleAxis(spec: FeatureSpec, previewNodeId: NodeId): HandleAxis | null {
  if (spec.nodeType === 'plane.offset') {
    // From the plane being offset, along its normal: the way the distance
    // actually moves it. Read off what the preview is wired to rather than off
    // the dialog's choice, because a face chosen in the view only becomes a
    // plane once the face node the preview made for it has been solved.
    const source = graph.incomingEdge(previewNodeId, 'plane');
    const base = source === undefined ? WORLD_XY : lastPlanes[source.from.node];
    if (base === undefined) return null;
    return { origin: base.origin, direction: base.normal, port: 'distance' };
  }

  if (spec.nodeType === 'solid.extrude') {
    const profile = dialog.operandNode('profile');
    if (profile === null) return null;
    const plane = planeOfProfile(profile);
    return {
      origin: centreOf(profile) ?? plane.origin,
      direction: plane.normal,
      port: 'distance',
    };
  }

  if (spec.nodeType === 'solid.fillet' || spec.nodeType === 'solid.chamfer') {
    const picked = pickedEdges;
    const index = picked?.indices[picked.indices.length - 1];
    if (picked === undefined || picked === null || index === undefined) return null;

    const edge = viewport.edgesOf(picked.body)?.[index];
    const centre = lastCentres.get(picked.body);
    if (edge === undefined || centre === undefined) return null;

    // Outward from the body, and square to the edge: the way the rounding
    // actually grows, rather than whichever way the edge happens to lie.
    const away = {
      x: edge.midpoint.x - centre.x,
      y: edge.midpoint.y - centre.y,
      z: edge.midpoint.z - centre.z,
    };
    const along = edge.direction;
    const projection = away.x * along.x + away.y * along.y + away.z * along.z;
    const outward = unit({
      x: away.x - along.x * projection,
      y: away.y - along.y * projection,
      z: away.z - along.z * projection,
    });

    return {
      origin: edge.midpoint,
      direction: outward,
      port: spec.nodeType === 'solid.fillet' ? 'radius' : 'distance',
      minimum: HANDLE_FLOOR,
    };
  }

  if (spec.nodeType === 'solid.shell') {
    const body = dialog.operandBody('solid');
    const picked = dialog.operandFace('solid');
    if (body === null || picked === null) return null;

    const faces = viewport.facesOf(body);
    const match = faces === undefined ? undefined : matchingFaces(faces, picked.normal)[picked.rank];
    if (match === undefined) return null;

    // A wall thickens into the body, away from the face being opened.
    return {
      origin: match.face.origin,
      direction: { x: -match.face.normal.x, y: -match.face.normal.y, z: -match.face.normal.z },
      port: 'thickness',
      minimum: HANDLE_FLOOR,
    };
  }

  return null;
}

/** Arrows on the model for the numbers the open dialog is about to commit. */
function refreshDragHandle(previewNodeId: NodeId | null): void {
  const spec = dialog.feature;

  // The pivot belongs to one move, and only while it is being set up.
  if (spec === null || spec.nodeType !== 'solid.move' || previewNodeId === null) {
    movePivot = null;
  }

  if (spec === null || previewNodeId === null) {
    viewport.setDragHandles([]);
    return;
  }

  viewport.setDragHandles(
    handleAxes(spec, previewNodeId).map((axis) => ({
      origin: axis.origin,
      direction: axis.direction,
      distance: dialog.numberOf(axis.port) ?? 0,
      ...(axis.minimum === undefined ? {} : { minimum: axis.minimum }),
      ...(axis.stalk === true ? { stalk: true } : {}),
      ...(axis.colour === undefined ? {} : { colour: axis.colour }),
      onDrag: (distance) => dialog.setNumber(axis.port, distance),
    })),
  );
}

const toolbar = new Toolbar(viewportEl, tabs, (spec) => {
  if (spec.kind === 'edit') {
    editSketch();
    return;
  }

  // The dialog takes the view from here: no leftover ghost from what was
  // selected a moment ago.
  ghostPin = null;
  edgesPin = null;
  viewport.clearChosenEdges();
  // A solid is no answer to an operand that wants a surface and copies faces
  // off solids: the operand is left waiting for a face to be clicked instead.
  const first = spec.operands[0];
  const solidSelected =
    selected !== null &&
    lastVisible.some(
      (body) =>
        nodeOfBody(body) === selected &&
        (selectedPort === undefined || body === bodyKey(selected, selectedPort)) &&
        knownForms.get(body) === 'solid',
    );
  const preselect =
    selected === null || (first?.copiesFace === true && solidSelected)
      ? null
      : { node: selected, port: selectedPort };
  dialog.open(spec, preselect);
});
// The view centres what it frames in the part of the canvas the toolbar
// leaves uncovered.
toolbar.onHeightChange((below) => viewport.setTopInset(below));

// --------------------------------------------------------------- file actions

function actionButton(
  label: string,
  title: string,
  onClick: () => void,
  glyph?: string,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tool-button';
  const drawn = glyph === undefined ? null : actionGlyph(glyph);
  if (drawn !== null) button.append(drawn);
  button.append(label);
  button.title = title;
  button.addEventListener('click', onClick);
  return button;
}

function newDocument(): void {
  // Clearing is an ordinary document edit, so Ctrl+Z brings the model back.
  history.capture();
  if (rolledBackTo !== null) setRolledBack(null);
  graph.restore({ version: 1, nodes: [], edges: [] });
  applySelection(null, true);
  setOpenDesign(null);
  requestSolve();
  statusEl.textContent = 'new document';
}

function downloadDocument(): void {
  const name = openDesign === null ? timestampedName('json') : `${nameOf(openDesign.path)}.json`;
  download(documentToText(graph.toJSON()), name, 'application/json');
  statusEl.textContent = 'document downloaded';
}

/**
 * Puts a saved document on screen, wherever it came from. Returns why it could
 * not, or null. An ordinary document edit, so Ctrl+Z brings back what was
 * there before.
 */
function loadDocument(text: string, design: OpenDesign | null): string | null {
  let restored: ReturnType<typeof parseDocument>;
  try {
    restored = parseDocument(text);
  } catch (thrown) {
    return thrown instanceof Error ? thrown.message : String(thrown);
  }
  history.capture();
  if (rolledBackTo !== null) setRolledBack(null);
  graph.restore(restored);
  ensurePieces(graph);
  foldAllLists(graph);
  applySelection(null, true);
  editor.frame();
  setOpenDesign(design, documentToText(graph.toJSON()));
  requestSolve();
  return null;
}

async function openDocumentFile(): Promise<void> {
  const file = await pickFile('.json,application/json');
  if (file === null) return;
  // A file from disk is not in the library: saving it asks where it goes.
  const refusal = loadDocument(await file.text(), null);
  statusEl.textContent = refusal ?? `opened ${file.name}`;
  if (refusal === null) library.close();
}

// ------------------------------------------------------------------ library

/**
 * Which library design is on screen, and the document as it was when opened
 * or last saved there, by a hash of its graph: whether there is anything to
 * save is a comparison with that. Kept beside the autosave, so a refresh that
 * brings the document back also brings back where it saves to.
 */
const OPEN_KEY = 'wirecad.library.open.v1';
let openDesign: OpenDesign | null = null;
let savedGraph: string | null = null;
let openVersion: number | null = null;
let unsaved = false;

/**
 * What a design is, for telling whether it has changed since it was saved.
 * Where the editor's layout put a node is left out: the layout moves nodes on
 * its own after a solve, and a design that only moved there is not edited.
 */
function designOf(data: unknown): string {
  return JSON.stringify(data, (key, value) => (key === 'position' ? undefined : value));
}

function graphHash(text: string): string | null {
  try {
    return hashText(designOf(parseDocument(text)));
  } catch {
    return null;
  }
}

function setOpenDesign(design: OpenDesign | null, savedText?: string): void {
  if (design?.path !== openDesign?.path || design === null) openVersion = null;
  openDesign = design;
  if (savedText !== undefined) savedGraph = graphHash(savedText);
  if (design === null) savedGraph = null;
  rememberOpenDesign();
  refreshTitle();
}

function rememberOpenDesign(): void {
  try {
    if (openDesign === null) window.localStorage.removeItem(OPEN_KEY);
    else window.localStorage.setItem(OPEN_KEY, JSON.stringify({ design: openDesign, savedGraph, version: openVersion }));
  } catch {
    // Without storage, a refresh forgets where the design saves to; it still saves as new.
  }
}

function readOpenDesign(): void {
  try {
    const stored = JSON.parse(window.localStorage.getItem(OPEN_KEY) ?? 'null') as {
      design?: OpenDesign;
      savedGraph?: string | null;
      version?: number | null;
    } | null;
    if (stored?.design === undefined) return;
    openDesign = stored.design;
    savedGraph = stored.savedGraph ?? null;
    openVersion = stored.version ?? null;
  } catch {
    // A design not remembered saves as a new one; nothing is lost.
  }
}

function refreshTitle(): void {
  unsaved = savedGraph === null || hashText(designOf(graph.toJSON())) !== savedGraph;
  titleEl.replaceChildren();
  const name = document.createElement('span');
  name.className = 'document-name';
  name.textContent = openDesign === null ? 'Untitled' : nameOf(openDesign.path);
  titleEl.append(name);
  if (openDesign !== null && openVersion !== null) {
    const version = document.createElement('span');
    version.className = 'document-version';
    version.textContent = `v${openVersion}`;
    titleEl.append(version);
  }
  if (unsaved && (openDesign !== null || graph.allNodes().length > 0)) {
    const mark = document.createElement('span');
    mark.className = 'document-unsaved';
    mark.textContent = 'unsaved';
    mark.title = openDesign === null ? 'Not in the library yet' : 'Changes not yet saved to the library';
    titleEl.append(mark);
  }
  titleEl.title =
    openDesign === null ? 'Not saved to the library' : `${openDesign.library} · ${openDesign.path}`;
}

const titleEl = document.createElement('button');
titleEl.type = 'button';
titleEl.className = 'document-title';
titleEl.addEventListener('click', () => library.toggle());

const library = new LibraryPanel(document.body, {
  documentText: () => documentToText(graph.toJSON()),
  thumbnail: async () => {
    try {
      return await viewport.snapshot();
    } catch {
      return null;
    }
  },
  load: (text, design) => loadDocument(text, design),
  isDirty: () => {
    refreshTitle();
    return unsaved && graph.allNodes().length > 0;
  },
  current: () => openDesign,
  setCurrent: (design, savedText) => setOpenDesign(design, savedText),
  setVersion: (version) => {
    openVersion = version;
    rememberOpenDesign();
    refreshTitle();
  },
  download: downloadDocument,
  openFromDisk: () => void openDocumentFile(),
  status: (text) => {
    statusEl.textContent = text;
  },
  follow: (text, design) => {
    let restored: ReturnType<typeof parseDocument>;
    try {
      restored = parseDocument(text);
    } catch (thrown) {
      statusEl.textContent = `the library's newer version could not be read — ${thrown instanceof Error ? thrown.message : String(thrown)}`;
      return;
    }
    // Undoable, like any change; and unlike opening a design, the camera and
    // the node editor stay where they are, so a model's steps are watched
    // from one place.
    history.capture();
    graph.restore(restored);
    ensurePieces(graph);
    foldAllLists(graph);
    if (rolledBackTo !== null && graph.getNode(rolledBackTo) === undefined) setRolledBack(null);
    applySelection(null, true);
    setOpenDesign(design, documentToText(graph.toJSON()));
    requestSolve();
  },
});
readOpenDesign();
refreshTitle();

/**
 * Writes the bodies out, in the format named.
 *
 * Asked for from a menu — on a node, on a body in the view, or in the
 * Structure panel — so what goes in is always what was right-clicked, not
 * whatever happened to be selected. Whether a surface can go in is the
 * format's question, answered by the worker.
 */
function exportBodies(bodies: readonly BodyKey[], format: ExportFormat): void {
  if (bodies.length === 0) {
    statusEl.textContent = 'nothing to export';
    return;
  }

  statusEl.textContent = `exporting ${format.toUpperCase()}…`;
  const message: MainToWorker = {
    type: 'export',
    requestId: ++requestId,
    format,
    document: graph.toJSON(),
    bodies: [...bodies],
  };
  worker.postMessage(message);
}

/** Every body a node makes, whichever of them is on screen. */
function bodiesOfNode(nodeId: NodeId): BodyKey[] {
  if (graph.getNode(nodeId) === undefined) return [];
  return graph
    .schemaOf(nodeId)
    .outputs.filter((port) => port.type === 'geometry' && port.echoes === undefined)
    .map((port) => bodyKey(nodeId, port.id));
}

toolbar.appendAction(titleEl);
toolbar.appendAction(actionButton('New', 'Empty document', newDocument, 'new'));
toolbar.appendAction(actionButton('Library', 'Browse and open designs (Ctrl+O)', () => library.toggle(), 'open'));
toolbar.appendAction(
  actionButton('Save', 'Save to the library as a new version (Ctrl+S); Ctrl+Shift+S saves a copy', () => void library.save(), 'save'),
);

const undoButton = actionButton('Undo', 'Ctrl+Z', () => applyHistory('undo'), 'undo');
const redoButton = actionButton('Redo', 'Ctrl+Shift+Z', () => applyHistory('redo'), 'redo');
toolbar.appendAction(undoButton);
toolbar.appendAction(redoButton);

// ------------------------------------------------------------- edge overlay

const EDGES_KEY = 'wirecad.edges';

// Only the glyph, for the same want of room as the controller's button.
const edgesButton = actionButton(
  '',
  'Show the edges of bodies over their shading',
  () => setEdgesShown(!viewport.edgesShown()),
  'edges',
);
edgesButton.setAttribute('aria-label', 'Edges');
edgesButton.classList.add('tool-button-glyph');
toolbar.appendAction(edgesButton);

function setEdgesShown(shown: boolean): void {
  viewport.setEdgesShown(shown);
  edgesButton.classList.toggle('is-on', shown);
  edgesButton.setAttribute('aria-pressed', String(shown));
  try {
    localStorage.setItem(EDGES_KEY, shown ? 'on' : 'off');
  } catch {
    // A browser that keeps nothing still has the toggle; it just forgets it.
  }
}

{
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(EDGES_KEY);
  } catch {
    stored = null;
  }
  setEdgesShown(stored !== 'off');
}

// --------------------------------------------------------------------- grid

const GRID_KEY = 'wirecad.grid';

const gridButton = actionButton(
  '',
  'Show the grid on the ground plane',
  () => setGridShown(!viewport.gridShown()),
  'grid',
);
gridButton.setAttribute('aria-label', 'Grid');
gridButton.classList.add('tool-button-glyph');
toolbar.appendAction(gridButton);

function setGridShown(shown: boolean): void {
  viewport.setGridShown(shown);
  gridButton.classList.toggle('is-on', shown);
  gridButton.setAttribute('aria-pressed', String(shown));
  try {
    localStorage.setItem(GRID_KEY, shown ? 'on' : 'off');
  } catch {
    // A browser that keeps nothing still has the toggle; it just forgets it.
  }
}

{
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(GRID_KEY);
  } catch {
    stored = null;
  }
  setGridShown(stored !== 'off');
}

// ------------------------------------------------------------- path tracing

const TRACE_KEY = 'wirecad.trace';

const traceButton = actionButton(
  '',
  'Path-trace the model while the view is still',
  () => {
    const enabled = !viewport.pathTracingEnabled();
    showPathTracing(enabled);
    try {
      localStorage.setItem(TRACE_KEY, enabled ? 'on' : 'off');
    } catch {
      // A browser that keeps nothing still has the toggle; it just forgets it.
    }
  },
  'trace',
);
traceButton.setAttribute('aria-label', 'Path tracing');
traceButton.classList.add('tool-button-glyph');
toolbar.appendAction(traceButton);

// Only a click is remembered. The default is worked out afresh each time, so
// the same browser on a machine with a real GPU is not held to a choice made
// for it on one without.
function showPathTracing(enabled: boolean): void {
  viewport.setPathTracing(enabled);
  traceButton.classList.toggle('is-on', enabled);
  traceButton.setAttribute('aria-pressed', String(enabled));
}

{
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(TRACE_KEY);
  } catch {
    stored = null;
  }
  // On unless asked otherwise, except where the GPU is emulated: there a
  // sample takes seconds and the page would stall every time the view rests.
  showPathTracing(stored === null ? !viewport.softwareRendering() : stored === 'on');
}

// ------------------------------------------------------------ six-axis input

const spaceMouse = new SpaceMouse();
viewport.setMotionSource(() => spaceMouse.motion());

// Only the glyph: the action row is already as wide as a laptop window allows,
// and a word more pushed this button off the end of it.
const spaceMouseButton = actionButton(
  '',
  'Connect a 3Dconnexion SpaceMouse',
  () => void spaceMouseClicked(),
  'spacemouse',
);
spaceMouseButton.setAttribute('aria-label', '3D Mouse');
spaceMouseButton.classList.add('tool-button-glyph');
toolbar.appendAction(spaceMouseButton);

function refreshSpaceMouseButton(): void {
  spaceMouseButton.classList.toggle('is-on', spaceMouse.connected);
  spaceMouseButton.title = !spaceMouse.supported
    ? 'A SpaceMouse needs WebHID, which this browser does not have — try Chrome or Edge'
    : spaceMouse.connected
      ? `${spaceMouse.name ?? 'SpaceMouse'} — click for settings`
      : 'Connect a 3Dconnexion SpaceMouse';
}

spaceMouse.onChange(refreshSpaceMouseButton);
refreshSpaceMouseButton();

// The driver's own scroll events would zoom the view a second time; see
// driver-scroll.ts. Held only over surfaces whose wheel does nothing native.
const inputRecorder = new InputRecorder();
const recordWheel = (event: WheelEvent, verdict: ScrollVerdict): void =>
  inputRecorder.record('wheel', {
    verdict,
    dx: event.deltaX,
    dy: event.deltaY,
    mode: event.deltaMode,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    trusted: event.isTrusted,
  });
installDriverScrollFilter(
  spaceMouse,
  [viewport.canvas, document.getElementById('node-editor')!],
  recordWheel,
);
spaceMouse.onRawReport((id, bytes) => inputRecorder.record('hid', { id, bytes }));
window.addEventListener(
  'keydown',
  (event) =>
    inputRecorder.record('key', {
      key: event.key,
      code: event.code,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
      shift: event.shiftKey,
    }),
  { capture: true },
);
window.addEventListener('resize', () =>
  inputRecorder.record('resize', {
    w: window.innerWidth,
    h: window.innerHeight,
    dpr: window.devicePixelRatio,
  }),
);

function recordInput(): void {
  const seconds = 10;
  const frame = (): void => {
    if (!inputRecorder.recording) return;
    inputRecorder.record('frame', { zoom: viewport.zoom });
    requestAnimationFrame(frame);
  };
  inputRecorder.run(seconds * 1000, (entries) => {
    const report = {
      what: 'wireCAD SpaceMouse input recording',
      device: spaceMouse.name,
      settings: spaceMouse.settings,
      userAgent: navigator.userAgent,
      devicePixelRatio: window.devicePixelRatio,
      entries,
    };
    download(JSON.stringify(report, null, 1), timestampedName('input.json'), 'application/json');
    statusEl.textContent = `input recorded: ${entries.length} events, saved`;
  });
  requestAnimationFrame(frame);
  statusEl.textContent = `recording input for ${seconds} s — push the cap a few times`;
}

// The two buttons every model has. On a Compact they are the left and right
// buttons; larger models put these first and number the rest after them.
spaceMouse.onButton((button) => {
  if (button === 0) viewport.isometricView();
  if (button === 1) viewport.fitView();
});

let closeSpaceMouseMenu: () => void = () => undefined;

async function spaceMouseClicked(): Promise<void> {
  if (!spaceMouse.supported) {
    statusEl.textContent = 'this browser has no WebHID, so no SpaceMouse — try Chrome or Edge';
    return;
  }
  if (spaceMouse.connected) {
    showSpaceMouseMenu();
    return;
  }
  try {
    await spaceMouse.request();
    statusEl.textContent = spaceMouse.connected
      ? `${spaceMouse.name ?? 'SpaceMouse'} connected`
      : 'no SpaceMouse chosen';
  } catch (thrown) {
    // Most often the operating system refusing access: on Linux the device
    // needs a udev rule before a browser may open it.
    const reason = thrown instanceof Error ? thrown.message : String(thrown);
    statusEl.textContent = `could not open the SpaceMouse: ${reason}`;
  }
}

function showSpaceMouseMenu(): void {
  closeSpaceMouseMenu();
  const { speed, invertPan, invertZoom, invertRotate } = spaceMouse.settings;
  const onOff = (on: boolean): string => (on ? 'on' : 'off');
  const items: MenuItem[] = [
    { action: 'faster', label: 'Faster', detail: `speed ×${speed.toFixed(2)}` },
    { action: 'slower', label: 'Slower' },
    { action: 'invert-pan', label: 'Invert pan', detail: onOff(invertPan), divide: true },
    { action: 'invert-zoom', label: 'Invert zoom', detail: onOff(invertZoom) },
    { action: 'invert-rotate', label: 'Invert rotation', detail: onOff(invertRotate) },
    { action: 'record', label: 'Record input', detail: '10 s, saved as a file', divide: true },
    { action: 'disconnect', label: 'Disconnect' },
  ];
  const rect = spaceMouseButton.getBoundingClientRect();
  closeSpaceMouseMenu = showMenu(viewportEl, {
    title: spaceMouse.name ?? 'SpaceMouse',
    items,
    clientX: rect.left,
    clientY: rect.bottom + 4,
    onChoose: (action) => {
      const step = 1.25;
      if (action === 'faster') spaceMouse.updateSettings({ speed: Math.min(speed * step, 10) });
      if (action === 'slower') spaceMouse.updateSettings({ speed: Math.max(speed / step, 0.1) });
      if (action === 'invert-pan') spaceMouse.updateSettings({ invertPan: !invertPan });
      if (action === 'invert-zoom') spaceMouse.updateSettings({ invertZoom: !invertZoom });
      if (action === 'invert-rotate') spaceMouse.updateSettings({ invertRotate: !invertRotate });
      if (action === 'record') {
        recordInput();
        return;
      }
      if (action === 'disconnect') {
        void spaceMouse.disconnect();
        statusEl.textContent = 'SpaceMouse disconnected';
        return;
      }
      // Speed is nudged in steps, so the menu stays up for the next one.
      if (action === 'faster' || action === 'slower') showSpaceMouseMenu();
    },
  });
}

// A device granted on an earlier visit is picked up without asking again.
spaceMouse.reconnect().catch(() => undefined);

function refreshHistoryButtons(): void {
  undoButton.disabled = !history.canUndo;
  redoButton.disabled = !history.canRedo;
}

function applyHistory(action: 'undo' | 'redo'): void {
  // An open dialog's preview is in the document. Stepping the document out from
  // under it would strand nodes the dialog still thinks it owns, so undo takes
  // the dialog back first — which is the step the person just made.
  if (dialog.isOpen) {
    dialog.close();
    return;
  }

  const changed = action === 'undo' ? history.undo() : history.redo();
  if (!changed) return;
  refreshHistoryButtons();
  // A session open over an undone edit is holding a copy of a sketch the
  // document no longer has, so it reads the node again.
  if (sketchSession.isActive) sketchSession.refresh();
  requestSolve();
}

/** The document-wide shortcuts, wherever the key was pressed: here, or in the node editor's own window. */
function onShortcut(event: KeyboardEvent): void {
  if (!event.ctrlKey && !event.metaKey) return;
  const target = event.target as HTMLElement | null;
  // Leave text fields to their own native undo, which still fires input events.
  if (target !== null && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) return;

  const key = event.key.toLowerCase();
  if (key === 'z' && !event.shiftKey) {
    event.preventDefault();
    applyHistory('undo');
  } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
    event.preventDefault();
    applyHistory('redo');
  } else if (key === 's') {
    event.preventDefault();
    if (event.shiftKey) library.saveAs();
    else void library.save();
  } else if (key === 'o') {
    event.preventDefault();
    library.toggle();
  }
}

document.addEventListener('keydown', onShortcut);

// ----------------------------------------------------------------- selection

/** A dialog waiting for an operand consumes the click instead of selecting. */
function applySelection(
  nodeId: NodeId | null,
  syncEditor: boolean,
  face: PickedFace | null = null,
  /** The body clicked, when the selection came from the view. */
  port?: PortId,
  /** Where on a solid the click landed, for a dialog that copies faces off. */
  solidFace?: FaceRef,
): void {
  if (nodeId !== null && dialog.isArmed && dialog.offerPick(nodeId, face, port, solidFace)) return;
  selected = nodeId;
  selectedPort = nodeId === null ? undefined : port;
  if (syncEditor) editor.setSelection(nodeId);
  viewport.setHighlight(nodeId === null ? null : { node: nodeId, port });
  structure.setSelection(nodeId === null ? null : { node: nodeId, port });
  showWhatItMade(nodeId, port);
}

/**
 * Shows what the selected node is responsible for.
 *
 * A node in the middle of a chain has usually been replaced by what came after
 * it — a profile by the body extruded from it, a body by the fillet on it — so
 * clicking it says nothing on its own. Its result is put back on screen as a
 * ghost until something else is selected. A node that holds no geometry of its
 * own but points at some, like a set of picked edges, lights up what it points
 * at instead.
 */
function showWhatItMade(nodeId: NodeId | null, port?: PortId): void {
  // While a dialog is up it owns the view, and selection means picking operands.
  if (dialog.isOpen) return;

  const before = `${ghostPin}/${edgesPin}`;
  ghostPin = null;
  edgesPin = null;

  const node = nodeId === null ? null : (graph.getNode(nodeId) ?? null);

  // A plane node makes no geometry — its whole content is a place in space — so
  // what it is responsible for is the plane itself, drawn where it is.
  const makesPlane =
    node !== null && graph.schemaOf(node.id).outputs.some((port) => port.type === 'plane');
  viewport.setSelectedPlane(makesPlane ? (lastPlanes[node!.id] ?? null) : null);

  if (node !== null) {
    const makes = graph
      .schemaOf(node.id)
      .outputs.some((port) => port.type === 'geometry' || port.type === 'sketch');
    // One body picked, already on screen as the model, has nothing to bring
    // back: ghosting its node would put up the node's other bodies too — the
    // other half of a split, where it was before something moved it.
    const picked = port === undefined ? null : bodyKey(node.id, port);
    const onScreen =
      picked !== null && lastVisible.includes(picked) && !lastPinnedShown.has(picked);
    if (makes && !onScreen) ghostPin = node.id;
    else if (node.type === 'edge.selection') edgesPin = bodyBehindSelection(node.id);
  }

  if (`${ghostPin}/${edgesPin}` === before) return;
  viewport.clearChosenEdges();
  requestSolve();
}

/** The body a set of picked edges was taken from, by way of what consumes it. */
function bodyBehindSelection(nodeId: NodeId): BodyKey | null {
  for (const edge of graph.outgoingEdges(nodeId)) {
    const source = graph.incomingEdge(edge.to.node, 'solid');
    if (source !== undefined) return bodyKey(source.from.node, source.from.port);
  }
  return null;
}

/**
 * Shows the selected node's plane once the solve has worked out where it is. A
 * plane made a moment ago has no position yet, and without this the square for
 * it would appear only when something else happened to redraw.
 */
function refreshPlaneHighlight(): void {
  const makesPlane = (nodeId: NodeId | null): nodeId is NodeId =>
    nodeId !== null &&
    graph.getNode(nodeId) !== undefined &&
    graph.schemaOf(nodeId).outputs.some((port) => port.type === 'plane');

  // A dialog building a plane shows the plane it is building, as it goes. A
  // plane makes no geometry, so without this its preview is the one preview
  // with nothing on screen.
  if (dialog.isOpen) {
    const preview = dialog.previewNodeId;
    if (makesPlane(preview)) {
      viewport.setSelectedPlane(lastPlanes[preview] ?? null);
      return;
    }
    // A dialog given a plane to work with — Split Body's — shows where it is,
    // because that is where the cut goes, and it is usually inside the body.
    const spec = dialog.feature;
    const operand = spec?.operands.find((entry) => entry.type === 'plane');
    const source = operand === undefined ? null : dialog.operandNode(operand.id);
    viewport.setSelectedPlane(makesPlane(source) ? (lastPlanes[source] ?? null) : null);
    return;
  }

  viewport.setSelectedPlane(makesPlane(selected) ? (lastPlanes[selected] ?? null) : null);
}

/** Lights up the edges a selected edge selection refers to, once they are drawn. */
function refreshEdgeHighlight(): void {
  const body = edgesPin;
  if (body === null || selected === null) return;

  const edges = viewport.edgesOf(body);
  if (edges === undefined) return;

  const stored = graph.inputValue(selected, 'refs');
  if (!Array.isArray(stored)) return;

  const refs = unpackEdgeRefs(
    stored.filter((value): value is number | string => typeof value === 'number' || typeof value === 'string'),
  );
  viewport.setChosenEdges(
    body,
    matchEdgeRefs(edges, refs).filter((index) => index >= 0),
  );
}

/**
 * Turn a picked face into the selector the face.plane node will re-resolve with:
 * its normal, and its position among the faces pointing the same way.
 */
function describePickedFace(hit: FaceHit): PickedFace | null {
  if (hit.faceIndex === null) return null;
  const faces = viewport.facesOf(hit.body);
  if (faces === undefined) return null;

  const picked = faces[hit.faceIndex];
  if (picked === undefined || !picked.planar) return null;

  const rank = matchingFaces(faces, picked.normal).findIndex((match) => match.face === picked);
  return rank < 0 ? null : { normal: picked.normal, rank };
}

dialog.onEdgesChanged((choice) => {
  const body = choice === null ? null : bodyFor(graph, choice.nodeId, choice.port);
  // An edge read back for an edit and not yet found on the mesh has no index.
  pickedEdges =
    body === null ? null : { body, indices: [...choice!.picks.keys()].filter((index) => index >= 0) };
  viewport.clearChosenEdges();
  if (pickedEdges !== null) viewport.setChosenEdges(pickedEdges.body, pickedEdges.indices);

  // Picking edges off a body while a preview replaces that body would take it
  // out of the view after the first one. It stays, as edges alone, and is the
  // only thing edge picking will hit until the dialog is done with it.
  pickPin = choice?.nodeId ?? null;
  viewport.setEdgeSource(body);
  requestSolve();
});

viewport.onEdgePick((hit) => {
  if (hit === null) return;
  const edge = viewport.edgesOf(hit.body)?.[hit.edgeIndex];
  if (edge === undefined) return;
  dialog.offerEdge(
    hit.nodeId,
    {
      index: hit.edgeIndex,
      ref: pickedEdgeRef(edge),
    },
    hit.portId,
  );
});

// Hover feedback while picking edges, so it is obvious what a click will take.
viewport.canvas.addEventListener('pointermove', (event) => {
  if (!dialog.isPickingEdges) return;
  viewport.setHoveredEdge(viewport.edgeAt(event.clientX, event.clientY));
});

viewport.onPick((hit) => {
  // A click that hands a dialog a whole body lights the body, not the face.
  viewport.setFaceHighlight(dialog.isArmed && dialog.wantsBody ? null : hit);
  if (hit === null) {
    applySelection(null, true);
    return;
  }
  applySelection(hit.nodeId, true, describePickedFace(hit), hit.portId, faceRefOnSolid(hit));
});

/**
 * The menu a right-click in the view opens.
 *
 * A body on screen and the node that made it are two views of one thing, so the
 * menu offers the same things for one as for the other — the node menu's own
 * entries, run by the same code — with what can only be said of a face on top.
 */
let closeViewportMenu: () => void = () => undefined;

viewport.onContextPick((hit, clientX, clientY) => {
  closeViewportMenu();
  // A dialog waiting for an operand owns the clicks, including this one.
  if (hit === null || dialog.isArmed) return;

  const nodeId = hit.nodeId;
  if (graph.getNode(nodeId) === undefined) return;
  applySelection(nodeId, true, null, hit.portId);

  const face = describePickedFace(hit);
  const items: MenuItem[] = [];
  if (hit.faceIndex !== null) {
    items.push(
      face === null
        ? {
            action: 'sketch-on-face',
            label: 'Sketch on this face',
            refusal: 'That face is not flat',
          }
        : {
            action: 'sketch-on-face',
            label: 'Sketch on this face',
            detail: 'and draw on it now',
          },
    );
    items.push({
      action: 'delete-face',
      label: 'Delete face',
      detail: 'and heal the gap over',
    });
    items.push({
      action: 'copy-face',
      label: 'Copy face as surface',
      detail: 'leaving the body whole',
    });
  }

  const onNode = nodeMenu(graph, nodeId, {
    editable: SketchSession.editable(graph, nodeId) || specForNode(graph, nodeId) !== null,
    shown: visibleNodes().includes(nodeId),
    rolledBackTo: rolledBackTo,
  });
  // Grouping gathers nodes picked in the graph; a body clicked in the view
  // is one thing, so only what concerns its own group is offered here.
  const relevant = onNode
    .filter((item) => item.action !== 'group')
    // The body clicked, not every body its node makes: one half of a split
    // exports alone from here.
    .map((item) =>
      item.action === 'export-stl'
        ? { ...item, detail: 'this body, for printing' }
        : item.action === 'export-step'
          ? { ...item, detail: 'this body, for other CAD' }
          : item,
    );
  for (const [index, item] of relevant.entries()) {
    items.push(index === 0 && items.length > 0 ? { ...item, divide: true } : item);
  }
  for (const [index, item] of colourItems(hit.body).entries()) {
    items.push(index === 0 && items.length > 0 ? { ...item, divide: true } : item);
  }

  closeViewportMenu = showMenu(viewportEl, {
    title: graph.getNode(nodeId)?.label ?? graph.schemaOf(nodeId).label,
    items,
    clientX,
    clientY,
    onChoose: (action) => {
      if (action === 'sketch-on-face') {
        if (face === null) return;
        startSketch({ kind: 'face', nodeId, port: hit.portId, normal: face.normal, rank: face.rank });
        return;
      }
      if (action === 'delete-face') {
        deleteFace(hit);
        return;
      }
      if (action === 'copy-face') {
        copyFace(hit);
        return;
      }
      if (action === 'export-stl' || action === 'export-step') {
        exportBodies([hit.body], action === 'export-stl' ? 'stl' : 'step');
        return;
      }
      if (runColourAction(action, hit.body, clientX, clientY)) return;
      editor.runMenuAction(nodeId, action as NodeMenuAction);
    },
  });
});

/**
 * Takes a face off a body: a `Delete Face` node, spliced in where the body is.
 *
 * Spliced rather than appended, so deleting a face from a body other features
 * are built on leaves them built on the healed body rather than on the one with
 * the hole still in it. At the end of a chain that is an ordinary append.
 */
function deleteFace(hit: FaceHit): void {
  const faces = viewport.facesOf(hit.body);
  const face = hit.faceIndex === null ? undefined : faces?.[hit.faceIndex];
  if (face === undefined) {
    statusEl.textContent = 'That face has not been solved yet — try again in a moment.';
    return;
  }

  history.capture();
  const node = graph.addNode('solid.defeature', {
    inputs: {
      fx: face.fraction.x,
      fy: face.fraction.y,
      fz: face.fraction.z,
      area: face.area,
    },
  });

  try {
    spliceAfter(graph, hit.nodeId, node.id, hit.portId);
  } catch (thrown) {
    graph.removeNode(node.id);
    history.forget();
    refreshHistoryButtons();
    statusEl.textContent = thrown instanceof Error ? thrown.message : String(thrown);
    return;
  }

  placeDownstream(graph, node.id);
  applySelection(node.id, true);
  editor.reveal(node.id);
  requestSolve();
}

/**
 * The face a click landed on, named by where it sits, when it is a face of a
 * solid: what a dialog copying faces off needs. A surface's own face is not
 * offered, because the surface itself is the thing to use.
 */
function faceRefOnSolid(hit: FaceHit): FaceRef | undefined {
  if (hit.faceIndex === null || knownForms.get(hit.body) !== 'solid') return undefined;
  const face = viewport.facesOf(hit.body)?.[hit.faceIndex];
  if (face === undefined) return undefined;
  return { fx: face.fraction.x, fy: face.fraction.y, fz: face.fraction.z, area: face.area };
}

/**
 * Takes a face off a body as a sheet of its own: a `Copy Face` node reading the
 * body, which stays as it was. Appended, not spliced in: nothing built on the
 * body is built on the copy.
 */
function copyFace(hit: FaceHit): void {
  const faces = viewport.facesOf(hit.body);
  const face = hit.faceIndex === null ? undefined : faces?.[hit.faceIndex];
  if (face === undefined) {
    statusEl.textContent = 'That face has not been solved yet — try again in a moment.';
    return;
  }

  history.capture();
  const node = graph.addNode('surface.copyface', {
    inputs: {
      fx: face.fraction.x,
      fy: face.fraction.y,
      fz: face.fraction.z,
      area: face.area,
    },
  });
  graph.connect({ node: hit.nodeId, port: hit.portId }, { node: node.id, port: 'solid' });
  placeDownstream(graph, node.id);
  applySelection(node.id, true);
  editor.reveal(node.id);
  requestSolve();
}

// Clicking one of the origin squares means that plane, which in this program is
// a node: the document gains one unless it already has that plane. Selecting it
// is what feeds it to whatever is asking, exactly as clicking a face does.
// Any other plane drawn is a node already, so clicking it is selecting it.
viewport.onPickPlaneNode((nodeId) => {
  if (graph.getNode(nodeId) === undefined) return;
  viewport.setFaceHighlight(null);
  applySelection(nodeId, true);
  editor.reveal(nodeId);
});

viewport.onPickDatum((axis) => {
  const existing = graph.allNodes().find((node) => node.type === `plane.${axis}`);
  if (existing === undefined) history.capture();

  const { nodeId, created } = originPlaneNode(graph, axis);
  viewport.setFaceHighlight(null);
  applySelection(nodeId, true);
  editor.reveal(nodeId);
  if (created) requestSolve();
});

// ------------------------------------------------------------------ controls

const sliderInputs = new Map<NodeId, { range: HTMLInputElement; readout: HTMLElement }>();

/** Named number nodes are the document's parameters, whatever document it is. */
function parameterNodes(): GraphNode[] {
  return graph.allNodes().filter((node) => node.type === 'math.number' && node.label !== undefined);
}

function sliderRange(value: number): { min: number; max: number } {
  const span = Math.max(10, Math.abs(value) * 3);
  return value < 0 ? { min: -span, max: span } : { min: 0, max: span };
}

function rebuildControls(): void {
  controls.replaceChildren();
  sliderInputs.clear();

  const parameters = parameterNodes();
  if (parameters.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'panel-empty';
    empty.textContent = 'Label a Number node to make it a parameter.';
    controls.append(empty);
    return;
  }

  for (const node of parameters) {
    const current = Number(graph.inputValue(node.id, 'value') ?? 0);
    const { min, max } = sliderRange(current);

    const wrapper = document.createElement('label');
    wrapper.className = 'control';

    const row = document.createElement('div');
    row.className = 'label-row';
    const name = document.createElement('span');
    name.textContent = node.label ?? 'Number';
    const readout = document.createElement('span');
    readout.textContent = String(current);
    row.append(name, readout);

    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(min);
    range.max = String(max);
    range.step = '0.5';
    range.value = String(current);

    // One snapshot per gesture, so a drag is a single undo step.
    let captured = false;
    range.addEventListener('pointerdown', () => {
      captured = false;
    });
    range.addEventListener('keydown', () => {
      captured = false;
    });
    range.addEventListener('input', () => {
      const next = Number(range.value);
      if (!captured) {
        captured = true;
        history.capture();
      }
      readout.textContent = String(next);
      graph.setInput(node.id, 'value', next);
      requestSolve();
    });

    wrapper.append(row, range);
    controls.append(wrapper);
    sliderInputs.set(node.id, { range, readout });
  }
}

function syncSlider(nodeId: NodeId): void {
  const bound = sliderInputs.get(nodeId);
  if (bound === undefined) return;
  const value = String(graph.inputValue(nodeId, 'value'));
  bound.range.value = value;
  bound.readout.textContent = value;
}

rebuildControls();
structure.setBodies(structureEntries());
const bodyColour = (key: BodyKey): string => colourOf(graph, key);
viewport.setColours(bodyColour);

// ------------------------------------------------------------------ autosave

let autosaveTimer = 0;
function scheduleAutosave(): void {
  window.clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => {
    refreshTitle();
    if (!writeAutosave(documentToText(graph.toJSON()))) {
      statusEl.textContent = 'autosave unavailable — save to a file instead';
    }
  }, 600);
}

// Editing a value in the node editor must move the slider that shows it: both
// panels are views of one document, not separate copies of the number.
graph.subscribe((change) => {
  refreshHistoryButtons();
  // Cheap, and any change can make or end a body: worked out again every time.
  structure.setBodies(structureEntries());
  viewport.setColours(bodyColour);
  scheduleAutosave();

  if (rolledBackTo !== null && graph.getNode(rolledBackTo) === undefined) setRolledBack(null);
  if (rolledBackTo !== null) {
    if (change.kind === 'node-added') {
      const cursor = timelineCursor !== null && graph.getNode(timelineCursor) !== undefined ? timelineCursor : rolledBackTo;
      timelineCursor = change.nodeId;
      graph.placeAfter(change.nodeId, cursor);
    }
    refreshRolledBackNodes();
  }

  if (change.kind === 'document-replaced') {
    rebuildControls();
    if (selected !== null && graph.getNode(selected) === undefined) applySelection(null, true);
    return;
  }
  if (change.kind === 'node-added' || change.kind === 'node-removed' || change.kind === 'node-renamed') {
    rebuildControls();
    return;
  }
  if (change.kind === 'input-changed' && change.portId === 'value') syncSlider(change.nodeId);
});

// -------------------------------------------------------------------- solver

const worker = new Worker(new URL('./worker/geometry-worker.ts', import.meta.url), {
  type: 'module',
});

let requestId = 0;
let inFlight = false;
let dirty = false;
/** The body an open dialog is picking from, kept on screen while it does. */
let pickPin: NodeId | null = null;
/** A selected node's own result, shown through whatever came after it. */
let ghostPin: NodeId | null = null;
/** The body a selected edge selection refers to, so its edges can be shown. */
let edgesPin: BodyKey | null = null;
/** The edges the open dialog has been given, for the handle to sit on. */
let pickedEdges: { body: BodyKey; indices: number[] } | null = null;
/**
 * What a feature being reopened is built on, kept on screen while it is.
 *
 * Rolling back to a node shows what that feature *made*. Editing it wants what
 * it was made *from* as well — the body the edges were picked off, the profile
 * that was extruded — because that is what was on screen while it was being
 * made, and because a fillet's arrow sits on an edge of that body and a shell's
 * on a face of it. Neither can be found on a body nothing has drawn.
 */
let editPins: NodeId[] = [];

/** The body the open sketch measures from, if a sketch is open and has one. */
function sketchBody(): BodyKey | null {
  return sketchSession.isActive ? sketchSession.referenceBody() : null;
}

let lastFacePickSource: string | null = null;

/**
 * Faces picked off a body its feature now stands over come off that body,
 * which only a solve can put back on screen. Arming the slot changes nothing
 * in the graph, so nothing else would ask for one, and until something did
 * every click landed on the feature itself.
 */
function refreshFacePickSource(): void {
  const source = dialog.isOpen ? dialog.facePickSource : null;
  const key = source === null ? null : `${source.node}/${source.port ?? ''}`;
  if (key === lastFacePickSource) return;
  lastFacePickSource = key;
  requestSolve();
}

/** Everything the view is being asked to show beyond the model itself. */
function pinnedNodes(): NodeId[] {
  // A sketch measures from the body its face is on, and that body has to be
  // there to click even when something built later has replaced it.
  const pins = [
    pickPin,
    ghostPin,
    nodeOrNull(edgesPin),
    nodeOrNull(sketchBody()),
    dialog.facePickSource?.node ?? null,
    ...editPins,
    ...profilePins,
  ].filter((id): id is NodeId => id !== null);
  return [...new Set(pins)];
}

function nodeOrNull(body: BodyKey | null): NodeId | null {
  return body === null ? null : nodeOfBody(body);
}

/** Every node the open dialog's feature reads, by the operands it was given. */
function dialogOperandNodes(): NodeId[] {
  const spec = dialog.feature;
  if (spec === null) return [];

  const nodes: NodeId[] = [];
  for (const operand of spec.operands) {
    const node = dialog.operandNode(operand.id);
    if (node !== null && graph.getNode(node) !== undefined) nodes.push(node);
  }
  return [...new Set(nodes)];
}

/**
 * The edges a reopened fillet or chamfer was given, found again on the body
 * they were taken from.
 *
 * At the time they were picked this came from the picking itself. Reopened, it
 * has to be read back out of the graph and matched against the body as it
 * stands now — the same matching a solve does, so the set shown is the set the
 * feature will actually round. Once placed, they are the dialog's own picks,
 * clicked in and out like new ones.
 */
function placeEditedEdges(): void {
  const unplaced = dialog.unplacedEdges;
  if (unplaced === null) return;
  const edges = viewport.edgesOf(unplaced.body);
  if (edges === undefined) return;
  dialog.placeEdges(matchEdgeRefs(edges, unplaced.refs));
}

function requestSolve(): void {
  if (inFlight) {
    dirty = true;
    return;
  }
  inFlight = true;
  const message: MainToWorker = {
    type: 'solve',
    requestId: ++requestId,
    document: graph.toJSON(),
    pinned: pinnedNodes(),
    ...(rolledBackTo === null ? {} : { rolledBackTo }),
  };
  // An extrude being set up asks what it would run into, so its operation and
  // target can default to what the geometry implies.
  const contact = dialog.isOpen ? dialog.contactRequest() : null;
  if (contact !== null) message.contact = contact;
  worker.postMessage(message);
}

worker.onmessage = (event: MessageEvent<WorkerToMain>) => {
  const message = event.data;

  if (message.type === 'ready') {
    statusEl.textContent = `kernel ready in ${(message.loadMs / 1000).toFixed(2)} s`;
    if (restoredFromAutosave) statusEl.textContent += ' · restored last session';
    if (autosaveProblem !== null) {
      statusEl.textContent += `\ncould not reopen your last session: ${autosaveProblem}`;
    }
    requestSolve();
    return;
  }

  if (message.type === 'exported') {
    const mime = message.format === 'stl' ? 'model/stl' : 'application/step';
    download(message.data, timestampedName(message.format), mime);
    const left =
      message.surfacesLeftOut > 0
        ? ` — ${message.surfacesLeftOut} surface${message.surfacesLeftOut === 1 ? '' : 's'} left out, which cannot be printed`
        : '';
    statusEl.textContent = `exported ${(message.data.byteLength / 1024).toFixed(0)} kB of ${message.format.toUpperCase()}${left}`;
    return;
  }

  if (message.type === 'failed') {
    statusEl.textContent = `failed: ${message.message}`;
    inFlight = false;
    return;
  }

  lastPlanes = message.planes;
  viewport.setDesignPlanes(designPlanes());
  lastReports = message.reports;
  if (message.contact !== undefined && dialog.isOpen) dialog.applyContact(message.contact);
  for (const mesh of message.meshes) {
    if (mesh.kind !== 'sketch') knownForms.set(mesh.body, mesh.kind);
    lastMeshes.set(mesh.body, mesh);
    const centre = centreOfMesh(mesh.positions);
    if (centre !== null) lastCentres.set(mesh.body, centre);
  }
  for (const body of [...lastMeshes.keys()]) {
    if (!message.visible.includes(body)) lastMeshes.delete(body);
  }
  solveCount += 1;
  lastVisible = message.visible;
  lastPinnedShown = new Set(message.pinnedShown);
  for (const mesh of message.meshes) viewport.setMesh(mesh);
  viewport.retain(message.visible);

  // A body only on screen because it was asked for is drawn as a ghost: edges
  // alone when something is being picked off it, faint when it is what the
  // selected node made. One that would be on screen anyway is left alone.
  const forced = new Set(message.pinnedShown);
  const ghosts = new Map<BodyKey, GhostMode>();
  // Pins are asked for by node; what comes back is each body the pin forced
  // on screen, so the half of a split nothing replaced is left alone.
  const facing = dialog.facePickSource;
  const picking = new Set(
    [pickPin, nodeOrNull(edgesPin), nodeOrNull(sketchBody()), facing?.node ?? null, ...editPins].filter(
      (id): id is NodeId => id !== null,
    ),
  );
  // Faces being picked off a body its preview now stands over come off that
  // body, drawn as outline, and not off the preview.
  viewport.setFaceSource(
    facing === null ? null : bodyFor(graph, facing.node, facing.port),
  );
  for (const body of message.pinnedShown) {
    if (picking.has(nodeOfBody(body))) ghosts.set(body, 'edges');
  }
  for (const body of message.pinnedShown) {
    // A node that says which faces it made shows those and nothing else: a
    // fillet is responsible for its rounding, not for the body it handed on.
    if (!ghosts.has(body)) {
      ghosts.set(body, viewport.hasFeatureFaces(body) ? 'faces' : 'faint');
    }
  }
  // The model as it stands, over the earlier state being looked at: edges
  // alone, because a faint solid of nearly the same shape is a smear rather
  // than a second reading of it.
  for (const body of message.rolledBack) ghosts.set(body, 'edges');
  // What is built on the point being looked at is drawn, not offered: a click
  // there means the body being worked on, which it sits on top of.
  viewport.setOutlined(message.rolledBack);
  lastOutlined = message.rolledBack;
  viewport.setGhosts(ghosts);

  // When such a node's result is still the model, there is nothing to ghost;
  // the faces it made are picked out on the model itself instead.
  const pin = ghostPin;
  const litOnModel =
    pin !== null &&
    message.visible.some(
      (body) => nodeOfBody(body) === pin && !forced.has(body) && viewport.hasFeatureFaces(body),
    );
  viewport.setLitFaces(litOnModel ? pin : null);
  refreshEdgeHighlight();
  refreshPlaneHighlight();
  // The body may have moved under an open sketch that measures from it.
  if (sketchSession.isActive) sketchSession.modelChanged();

  // A reopened fillet shows the edges it holds, on the body they came off,
  // which is also where its arrow sits. Both need that body meshed, so this
  // waits for the solve that pinned it rather than happening as the dialog
  // opens.
  placeEditedEdges();

  // A handle placed against the model needs the model: the first mesh for a
  // preview arrives after the preview itself, and the arrows wait for it.
  if (dialog.isOpen) {
    refreshDragHandle(dialog.previewNodeId);
    const preview = dialog.previewNodeId;
    dialog.setProblem(
      preview === null ? null : (message.reports.find((entry) => entry.nodeId === preview)?.error ?? null),
    );
  }
  viewport.frameOnce();
  editor.setStatuses(message.reports);
  // A plane is drawn without being a body, and its eye has to say so too.
  editor.setShown([...visibleNodes(), ...designPlanes().map((entry) => entry.nodeId)]);
  structure.setForms(knownForms);

  // Rolled back to a feature that is failing, there is nothing of it to draw —
  // and an empty view with no reason given is the worst way to be told.
  if (rolledBackTo !== null) {
    const report = message.reports.find((entry) => entry.nodeId === rolledBackTo);
    const name = graph.getNode(rolledBackTo)?.label ?? graph.schemaOf(rolledBackTo).label;
    if (report?.error !== undefined) {
      statusEl.textContent = `${name} is failing, so there is nothing of it to show — ${report.error}`;
    } else if (report?.status === 'skipped') {
      statusEl.textContent = `${name} has nothing to work on, so there is nothing of it to show`;
    }
  }

  const errors = message.reports.filter((report) => report.error !== undefined);
  // The headline the sidebar puts above these numbers.
  statsEl.dataset.state = message.stats.errored > 0 ? 'error' : 'ok';
  statsEl.textContent =
    `${message.stats.evaluated} evaluated · ${message.stats.cached} cached · ` +
    `${message.stats.errored} errored` +
    (message.stats.suppressed > 0 ? ` · ${message.stats.suppressed} suppressed` : '') +
    `\nsolve ${message.solveMs.toFixed(1)} ms · ` +
    `mesh ${message.meshMs.toFixed(1)} ms · ${message.triangles} triangles sent` +
    (errors.length > 0 ? `\n${errors[0]!.error}` : '');

  inFlight = false;
  if (dirty) {
    dirty = false;
    requestSolve();
  }
};

// ------------------------------------------------------- the editor's window

const editorElement = document.getElementById('node-editor')!;
const popOutBar = document.createElement('div');
popOutBar.className = 'editor-popout-bar';
// The editor would take a press here as the start of a marquee.
popOutBar.addEventListener('pointerdown', (event) => event.stopPropagation());
editorElement.append(popOutBar);

/** Pop out: floating where the browser can float a window, an ordinary one where not. */
const popOutButton = document.createElement('button');
popOutButton.type = 'button';
popOutButton.className = 'editor-popout';
/** An ordinary window as well, for a second monitor: it can be maximised. */
const windowButton = document.createElement('button');
windowButton.type = 'button';
windowButton.className = 'editor-popout editor-popout-window';
windowButton.textContent = 'Window';
windowButton.title =
  'Move the node editor into an ordinary browser window, which can be maximised but goes behind the main one';
popOutBar.append(windowButton, popOutButton);

function refreshPopOutButton(): void {
  const open = editorWindow.isOpen;
  popOutButton.textContent = open ? 'Dock' : 'Pop out';
  popOutButton.title = open
    ? 'Put the node editor back under the view (closing its window does the same)'
    : EditorWindow.canFloat
      ? 'Float the node editor in a window that stays on top'
      : 'Move the node editor into a window of its own';
  // Where nothing floats, Pop out already is the ordinary window.
  windowButton.hidden = open || !EditorWindow.canFloat;
}

const editorWindow = new EditorWindow(editorElement, {
  onOpen: (popup) => {
    main.classList.add('editor-detached');
    // Nothing on this page hears a key pressed over there.
    popup.document.addEventListener('keydown', onShortcut);
    installDriverScrollFilter(spaceMouse, [editorElement], recordWheel, popup);
    layout.setClock(popup);
    refreshPopOutButton();
    editor.frame();
  },
  onDock: () => {
    main.classList.remove('editor-detached');
    layout.setClock(window);
    refreshPopOutButton();
    editor.frame();
  },
});

async function popOut(kind: EditorWindowKind): Promise<void> {
  if (await editorWindow.open(kind)) return;
  statusEl.textContent =
    kind === 'floating'
      ? 'The browser would not float the node editor — try Window instead.'
      : 'The browser blocked the node editor’s window — allow pop-ups for this site and try again.';
}

popOutButton.addEventListener('click', () => {
  if (editorWindow.isOpen) {
    editorWindow.dock();
    return;
  }
  void popOut('floating');
});
windowButton.addEventListener('click', () => void popOut('window'));
refreshPopOutButton();

// ------------------------------------------------------------------ splitter

const main = document.querySelector('main')!;
const splitter = document.getElementById('splitter')!;

splitter.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  splitter.setPointerCapture(event.pointerId);

  const onMove = (move: PointerEvent) => {
    const rect = main.getBoundingClientRect();
    const editorHeight = Math.min(Math.max(rect.bottom - move.clientY, 120), rect.height - 160);
    main.style.gridTemplateRows = `1fr 6px ${editorHeight}px`;
  };

  const onUp = () => {
    splitter.removeEventListener('pointermove', onMove);
    splitter.removeEventListener('pointerup', onUp);
  };

  splitter.addEventListener('pointermove', onMove);
  splitter.addEventListener('pointerup', onUp);
});

refreshHistoryButtons();
statusEl.textContent = 'loading OpenCASCADE kernel…';

if (import.meta.env.DEV) {
  Reflect.set(window, 'wirecad', {
    graph,
    viewport,
    editor,
    editorWindow,
    history,
    spaceMouse,
    reports: () => lastReports,
    meshes: () => [...lastMeshes.values()],
    solves: () => solveCount,
    planes: () => lastPlanes,
    solve: () => requestSolve(),
    visible: () => visibleNodes(),
    bodies: () => lastVisible,
    outlined: () => lastOutlined,
    pending: () => inFlight,
    starter: buildStarterModel,
    /** A design put on screen as if opened from a file: how `wirecad look` shows one. */
    load: (text: string) => loadDocument(text, null),
    /** A picture of the view as the library would keep it, for `wirecad look`. */
    snapshot: async (width: number, height: number) => {
      const bytes = await viewport.snapshot(width, height);
      if (bytes === null) return null;
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    },
    rejected: readRejected,
    autosaveProblem: () => autosaveProblem,
    /** The design on screen, as the library knows it, and the graph now, for a test to compare. */
    openDesign: () => ({ design: openDesign, savedGraph, now: hashText(designOf(graph.toJSON())), unsaved }),
    select: (nodeId: NodeId) => applySelection(nodeId, true),
    dialog,
    faceAt: (x: number, y: number) => viewport.faceAt(x, y),
    handleAt: () => viewport.handleScreenPosition(),
    handles: () => viewport.handleScreenPositions(),
    rolledBackTo: () => rolledBackTo,
    rollBack: (nodeId: NodeId | null) => setRolledBack(nodeId),
    sketch: sketchSession,
    screenOfSketch: (u: number, v: number) => {
      const plane = lastPlanes[graph.incomingEdge(selected!, 'plane')?.from.node ?? ''] ?? WORLD_XY;
      return viewport.screenPositionOf(pointOnPlane(plane, u, v));
    },
  });
}

// Tells the startup error reporter in index.html that the app is up, so that
// anything thrown from here on is not reported as a failure to start.
Object.assign(window, { __wirecadStarted: true });
