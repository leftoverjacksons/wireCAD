import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { bodyOf, nodeOfBody, type BodyKey } from './core/body.js';
import type { NodeId, PlaneValue, PortId, Vec3 } from './core/types.js';
import type { Motion } from './input/spacemouse.js';
import { STILL, isStill, smoothMotion } from './input/spacemouse.js';
import type { EdgeInfo, FaceInfo } from './geometry/kernel.js';
import { planeYAxis } from './geometry/plane.js';
import { DEFAULT_COLOUR } from './core/appearance.js';
import { Occlusion } from './occlusion.js';
import type { PathTracing } from './path-tracing.js';
import type { MeshKind, MeshPayload } from './worker/protocol.js';

/**
 * The direction an isometric view looks from, with Z up: equally along each
 * axis, which is what makes all three foreshorten by the same amount and draw
 * 120° apart on screen.
 */
const ISOMETRIC = new THREE.Vector3(1, -1, 1).normalize();

/**
 * How fast a six-axis controller moves the view at full deflection. Pan is in
 * view heights a second, so it feels the same at any zoom; zoom is the natural
 * log of the factor a second; rotation is radians a second.
 */
const MOTION_PAN_RATE = 1.2;
const MOTION_ZOOM_RATE = 1.6;
const MOTION_ROTATE_RATE = 2.2;
/** How close to straight down or straight up a controller may tip the view. */
const MOTION_POLE_MARGIN = 0.01;

/**
 * The layer the opaque bodies are put on, in addition to the default one, for
 * the frame's first pass. Ambient occlusion is worked out from that pass alone:
 * a translucent datum plane or a sketch lying on a face would otherwise darken
 * the body around it as if it were solid.
 */
const BODY_LAYER = 1;

/**
 * The layer solid bodies are put on while a section cuts them, for the pass
 * that caps the cut. Sheets stay off it: they have no inside, and a sheet seen
 * from behind would be hatched as if cut.
 */
const CAP_LAYER = 2;

/**
 * How far ambient occlusion reaches, as a fraction of the model's radius. Set
 * from the model rather than the view, so creases do not darken and lighten as
 * the view zooms.
 */
const OCCLUSION_REACH = 0.12;
/** How dark full occlusion gets, from 0 for none to 1 for black. */
const OCCLUSION_STRENGTH = 0.85;

/** How close a pointer has to be to the handle's head, in pixels. */
const HANDLE_GRAB = 16;
/** Dragged distances land on this, in millimetres. */
const HANDLE_STEP = 0.1;

/** Which of the three origin planes this is, if it is one of them. */
function datumMatching(plane: PlaneValue): DatumAxis | null {
  const { origin, normal } = plane;
  if (Math.hypot(origin.x, origin.y, origin.z) > 1e-6) return null;

  const along = (x: number, y: number, z: number): boolean =>
    Math.abs(Math.abs(normal.x * x + normal.y * y + normal.z * z) - 1) < 1e-6;

  if (along(0, 0, 1)) return 'xy';
  if (along(0, 1, 0)) return 'xz';
  if (along(1, 0, 0)) return 'yz';
  return null;
}

function isDatumAxis(value: string): value is DatumAxis {
  return value === 'xy' || value === 'xz' || value === 'yz';
}

/** The same plane, to within what a solve's rounding leaves. */
function samePlane(a: PlaneValue, b: PlaneValue): boolean {
  const near = (p: Vec3, q: Vec3): boolean =>
    Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6 && Math.abs(p.z - q.z) < 1e-6;
  return near(a.origin, b.origin) && near(a.normal, b.normal) && near(a.xAxis, b.xAxis);
}

/** A unit square's outline, as every plane's square is drawn before it is scaled. */
const SQUARE_CORNERS = [
  new THREE.Vector3(-0.5, -0.5, 0),
  new THREE.Vector3(0.5, -0.5, 0),
  new THREE.Vector3(0.5, 0.5, 0),
  new THREE.Vector3(-0.5, 0.5, 0),
  new THREE.Vector3(-0.5, -0.5, 0),
];

/** Snapped, and free of the trailing noise that dividing by a tenth leaves. */
function round(value: number, step: number): number {
  return Number((Math.round(value / step) * step).toFixed(3));
}

/** One of the three planes through the origin, by the axes it contains. */
export type DatumAxis = 'xy' | 'xz' | 'yz';

export interface FaceHit {
  /** The body hit: one output of a node, since a split makes two from one. */
  body: BodyKey;
  nodeId: NodeId;
  portId: PortId;
  faceIndex: number | null;
}

/**
 * What the selection lights up: one body, or every body a node makes.
 *
 * Clicking half of a split selects that half; selecting the split's node in the
 * graph selects what it made, which is both.
 */
export interface Highlight {
  node: NodeId;
  port?: PortId;
}

/**
 * A distance the person can drag, rather than only type.
 *
 * `origin` is where the measurement starts and `direction` which way it runs;
 * the head sits at `distance` along it. Dragging reports a new distance, which
 * is the owner's to apply — the handle never changes anything itself.
 */
export interface DragHandle {
  origin: Vec3;
  direction: Vec3;
  distance: number;
  /** Smallest distance the drag may report, for a number that cannot be zero. */
  minimum?: number;
  /**
   * Draw the arrow a fixed length out from the origin and add the distance to
   * that, rather than letting the distance be the whole of its length.
   *
   * A number that starts at zero, and may go either way from it, has no length
   * to draw and nothing to take hold of — and three of them at once would put
   * all three heads on the same point. A stalk gives each one somewhere to be.
   */
  stalk?: boolean;
  /** The arrow's colour, for a set of them that have to be told apart. */
  colour?: number;
  onDrag(distance: number): void;
}

/**
 * How a body is drawn when it is not being drawn the ordinary way.
 *
 * 'edges' is a body being picked from underneath its own preview. 'faint' is a
 * whole result standing in for what replaced it. 'faces' is the same idea
 * narrowed to what a node actually added: a fillet is responsible for its
 * rounding, not for the body it handed on.
 */
export type GhostMode = 'edges' | 'faint' | 'faces';

export interface EdgeHit {
  body: BodyKey;
  nodeId: NodeId;
  portId: PortId;
  edgeIndex: number;
}

export class Viewport {
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  /**
   * How much of the model, in millimetres, the viewport shows from top to
   * bottom before the controls' own zoom is applied.
   *
   * An orthographic camera has no field of view, so how large the model looks
   * has nothing to do with how far away the camera is: it is this, and the zoom
   * the controls keep. Framing sets it; resizing reads it.
   */
  private viewHeight = 240;
  private readonly renderer: THREE.WebGLRenderer;
  /** Darkens the bodies where they shade one another. */
  private readonly occlusion: Occlusion;
  /** What the occlusion was last worked out for: the camera, then each body's geometry. */
  private occlusionKey: number[] = [];
  private readonly background: THREE.Texture;
  /** Whether a body's B-rep edges are drawn over it when nothing asks for them. */
  private showEdges = true;
  /** Made the first time tracing is asked for, since most of its cost is up front. */
  private pathTracing: PathTracing | null = null;
  /**
   * Whether traced samples outlive a camera move (docs/temporal-reuse.md).
   * Opt-in, with `?reuse=1`, until it has been seen right on a real GPU.
   */
  private readonly reuseSamples =
    typeof location !== 'undefined' && new URLSearchParams(location.search).get('reuse') === '1';
  /** Set while the tracer's module is being fetched, so it is asked for once. */
  private pathTracingLoading = false;
  private tracingWanted = false;
  /** Set after a lost GPU context; see the restore handler in the constructor. */
  private tracingSuspended = false;
  /** The lights tracing copies; the hemisphere is the rasteriser's alone. */
  private readonly directionalLights: THREE.DirectionalLight[] = [];
  private dimmed = false;
  private readonly controls: OrbitControls;
  private readonly meshes = new Map<BodyKey, THREE.Mesh>();
  private readonly kinds = new Map<BodyKey, MeshKind>();
  private readonly faces = new Map<BodyKey, FaceInfo[]>();
  private readonly faceIds = new Map<BodyKey, Uint32Array>();
  private readonly edgeLines = new Map<BodyKey, THREE.LineSegments>();
  private readonly edges = new Map<BodyKey, EdgeInfo[]>();
  /** Faces each body's node brought into being, by index into its face list. */
  private readonly featureFaces = new Map<BodyKey, number[]>();

  /**
   * A body's material, one per colour in use. Shared, not one per body: the
   * path tracer rebuilds its scene when a body's material changes, and that
   * is the signal a recolour should give it, where a colour changed in place
   * would leave the traced image the old colour.
   */
  private readonly solidMaterials = new Map<string, THREE.MeshStandardMaterial>();
  /**
   * A sheet's, one per colour: seen from both sides, with its back a cooler
   * colour, so which way it faces can be read off the screen — that is what
   * decides a split's Front and Back, and which way a thickening grows.
   */
  private readonly sheetMaterials = new Map<string, THREE.MeshStandardMaterial>();
  /** What colour each body is, asked of the design. */
  private colourSource: (key: BodyKey) => string = () => DEFAULT_COLOUR;
  /** The colour each body was last given a material for. */
  private readonly drawnColours = new Map<BodyKey, string>();
  private readonly sketchMaterial = new THREE.MeshStandardMaterial({
    color: 0xf4ff61,
    metalness: 0.0,
    roughness: 0.6,
    transparent: true,
    opacity: 0.42,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  private readonly sketchHighlightMaterial = new THREE.MeshStandardMaterial({
    color: 0xfaffb0,
    metalness: 0.0,
    roughness: 0.5,
    emissive: 0x4a4a00,
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  /**
   * Highlights on a solid body are tints laid over it, not materials swapped
   * onto it. The body keeps its own material whatever is selected, so the
   * raster, the occlusion and the path tracer all see the same surface, and
   * choosing a face no longer restarts tracing or bounces the selection colour
   * onto the faces beside it. Drawn with the other overlays: unlit, so the
   * colour means the same traced or not, and pulled towards the camera so it
   * does not fight the surface it lies on.
   */
  private readonly bodyTint = tint(0xffc061, 0.3);
  private readonly faceTint = tint(0x5cecff, 0.8);
  /** The ghost's colour, for faces picked out on the model itself. */
  private readonly litTint = tint(0xa78bfa, 0.65);
  /**
   * A body a dialog has taken, or would take on a click: the picked face's
   * colour, lighter, since it covers the whole body. The selection's warm
   * tint is all but lost on the default orange.
   */
  private readonly pickTint = tint(0x5cecff, 0.45);
  private readonly tintOpacity = new Map<THREE.Material, number>([
    [this.bodyTint, 0.3],
    [this.faceTint, 0.8],
    [this.litTint, 0.65],
    [this.pickTint, 0.45],
  ]);
  /**
   * Per body, the triangles to tint: its own geometry object sharing the body's
   * vertex buffers, so it has groups of its own and costs no memory.
   */
  private readonly tints = new Map<BodyKey, THREE.Mesh>();

  // Transparent, though fully opaque, only so they draw after the highlight
  // tints, which are transparent and come first by render order: a line
  // under a tint would be tinted with the face.
  private readonly edgeMaterial = new THREE.LineBasicMaterial({ color: 0x2a2f63, transparent: true });
  /**
   * A body's edges while the edge overlay is off. Invisible rather than removed,
   * so the lines stay where picking can still find them and the hovered and
   * chosen edges, which are separate groups of the same lines, still draw.
   */
  private readonly hiddenEdgeMaterial = new THREE.LineBasicMaterial({ visible: false });
  // WebGL ignores line width, so a picked edge has to read by colour alone.
  private readonly edgeHoverMaterial = new THREE.LineBasicMaterial({ color: 0xaff6ff, transparent: true });
  private readonly edgeChosenMaterial = new THREE.LineBasicMaterial({ color: 0xff61c6, transparent: true });

  private readonly raycaster = new THREE.Raycaster();
  private pickListener: ((hit: FaceHit | null) => void) | null = null;
  private datumListener: ((axis: DatumAxis) => void) | null = null;
  private planeNodeListener: ((nodeId: NodeId) => void) | null = null;
  private contextListener:
    | ((hit: FaceHit | null, clientX: number, clientY: number) => void)
    | null = null;
  /** The three origin planes, drawn faintly and pickable like anything else. */
  private readonly datums = new THREE.Group();
  private readonly datumFaces: THREE.Mesh[] = [];
  /** Hovered and picked squares, by origin axis or by the plane node drawn. */
  private hoveredDatum: string | null = null;
  private pickedDatum: string | null = null;
  /**
   * Every other plane the design makes — an offset plane, a plane of a plane —
   * drawn and pickable as the origin three are, so a plane is chosen by
   * clicking it rather than from a list. Laid across the bodies, as the
   * selected plane is.
   */
  private readonly designPlanes = new THREE.Group();
  private readonly grid = new THREE.GridHelper(400, 40, 0x3f6f9c, 0x232a52);
  private designPlaneValues: ReadonlyArray<{ nodeId: NodeId; plane: PlaneValue }> = [];
  private readonly designPlaneFaces: THREE.Mesh[] = [];
  /** A square standing in for a plane that is not one of the three. */
  private planeGhost: THREE.Group | null = null;
  /**
   * While a dialog waits for a profile: sketches, regions and curves alike,
   * come first under the pointer, so one lying on a face is not lost to it and
   * an open curve with no region can be clicked by its lines.
   */
  private profilePicking = false;
  /** While a dialog waits for a plane: a drawn plane wins over a body behind it. */
  private planePicking = false;
  private hoveredSketch: BodyKey | null = null;
  /**
   * While a dialog asks for a body rather than a face — what Union, Cut and
   * Intersect take — the body under the pointer lights whole, and so do those
   * already chosen: a click there takes the body, and a face lit on it would
   * say otherwise.
   */
  private bodyPicking = false;
  /** Nodes whose bodies a click would be refused: the dialog's own preview. */
  private unpickable: ReadonlySet<NodeId> = new Set();
  private hoveredBody: BodyKey | null = null;
  private pickedBodies: readonly Highlight[] = [];
  /**
   * Pushed away from the camera, so a plane lying in a face is consistently
   * behind it. Without that the two tie in the depth test, and which wins
   * goes by each triangle's rounding: an offset plane on the face of a plate
   * tinted some of its triangles and not others, drawing a wedge across it.
   */
  private readonly datumMaterial = new THREE.MeshBasicMaterial({
    color: 0xa78bfa,
    transparent: true,
    opacity: 0.5,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  private readonly datumHoverMaterial = new THREE.MeshBasicMaterial({
    color: 0xff61c6,
    transparent: true,
    opacity: 0.3,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  private readonly datumEdgeMaterial = new THREE.LineBasicMaterial({
    color: 0xa78bfa,
    transparent: true,
    opacity: 0.5,
  });
  private readonly datumEdgeHoverMaterial = new THREE.LineBasicMaterial({
    color: 0xff61c6,
    transparent: true,
    opacity: 0.9,
  });
  /**
   * The selected plane again, drawn through whatever is in front of it: faint,
   * with a dashed edge, as a drawing shows a hidden line. A plane made to cut a
   * body usually runs through it, and depth-tested alone all of it inside the
   * body would be hidden.
   */
  private readonly planeXrayMaterial = new THREE.MeshBasicMaterial({
    color: 0xff61c6,
    transparent: true,
    opacity: 0.14,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  });
  private readonly planeXrayEdgeMaterial = new THREE.LineDashedMaterial({
    color: 0xff61c6,
    transparent: true,
    opacity: 0.85,
    dashSize: 0.035,
    gapSize: 0.025,
    depthTest: false,
  });
  private edgePickListener: ((hit: EdgeHit | null) => void) | null = null;
  private highlighted: Highlight | null = null;
  private highlightedFace: FaceHit | null = null;
  private hoveredEdge: EdgeHit | null = null;
  private chosenEdges = new Map<BodyKey, Set<number>>();
  private edgePicking = false;
  /**
   * Bodies not drawn the ordinary way.
   *
   * 'edges' is for one being picked from underneath its own preview: still
   * there to pick, not there to look at. 'faint' is for one being pointed at —
   * what a node made, shown through whatever has replaced it since.
   */
  private ghosts = new Map<BodyKey, GhostMode>();
  /** A node whose own faces are picked out on a body drawn the ordinary way. */
  private litFaces: NodeId | null = null;
  /** While set, only this body's edges can be picked. */
  private edgeSource: BodyKey | null = null;
  /**
   * While set, only this body's faces can be picked — though it may be drawn
   * as outline only, under the preview of what is being made from it.
   */
  private faceSource: BodyKey | null = null;
  /**
   * Bodies drawn only as an outline because the view is rolled back past them.
   * They are a picture of what is built on the point being looked at, not
   * something to work on, and they sit almost exactly where the body being
   * worked on is: left pickable, they took clicks meant for it.
   */
  private outlined = new Set<BodyKey>();
  private framed = false;
  /** Where six-axis motion comes from, asked once a frame. */
  private motionSource: (() => Motion) | null = null;
  /** What the controller said, eased over the last few frames. */
  private motion: Motion = STILL;
  private lastFrame: number | null = null;
  /**
   * How much of the top of the canvas is covered by the toolbar, in pixels.
   * What is framed is centred in the rest, because the middle of the glass is
   * not the middle of what can be seen through it.
   */
  private topInset = 0;
  private pickingEnabled = true;
  /** Every arrow currently offered. Three of them, along X, Y and Z, is a gizmo. */
  private handles: DragHandle[] = [];
  private handleObjects: Array<THREE.Line | THREE.Mesh> = [];
  /** Materials made for a coloured arrow, which are this object's to free. */
  private handleMaterials: THREE.Material[] = [];
  /** What a drag in progress started from, in screen terms. */
  private drag: {
    handle: DragHandle;
    x: number;
    y: number;
    distance: number;
    /** Unit vector along the axis as it appears on screen. */
    dirX: number;
    dirY: number;
    /** Pixels per millimetre along it, at the moment the drag began. */
    scale: number;
  } | null = null;
  /** Where the camera was before a sketch took it, so leaving can give it back. */
  private savedView: {
    position: THREE.Vector3;
    target: THREE.Vector3;
    up: THREE.Vector3;
    zoom: number;
    height: number;
  } | null =
    null;

  private readonly overlay: Array<THREE.LineSegments | THREE.Points> = [];
  private readonly annotations: THREE.LineSegments[] = [];
  private readonly cameraListeners = new Set<() => void>();
  /** Dimensions are the interface talking about the sketch, not the sketch. */
  private readonly annotationMaterial = new THREE.LineBasicMaterial({
    color: 0x5cecff,
    depthTest: false,
    transparent: true,
  });
  /** A dimension or relation picked out, in the colour everything picked wears. */
  private readonly annotationPickedMaterial = new THREE.LineBasicMaterial({
    color: 0xff61c6,
    depthTest: false,
    transparent: true,
  });
  // The sketch being edited sits on the face it defines, so it is drawn without
  // depth testing: what you are editing is never hidden by what it produces.
  //
  // These, the dimensions and the handles are all transparent at full opacity.
  // three.js draws every transparent thing after every opaque one, whatever the
  // render order, and a body's edges and tints are transparent: anything drawn
  // over the model has to be in the same queue for its render order to count.
  // Opaque, the sketch's own dark edges were painted over the lines being drawn.
  private readonly overlayMaterial = new THREE.LineBasicMaterial({
    color: 0x5cecff,
    depthTest: false,
    transparent: true,
  });
  private readonly overlayPickedMaterial = new THREE.LineBasicMaterial({
    color: 0xff61c6,
    depthTest: false,
    transparent: true,
  });
  /**
   * What the body lent the sketch to measure from. The body's own colour rather
   * than the drawing's, because it is the body's: nothing here was drawn, and
   * none of it moves when the sketch is pushed about.
   */
  private readonly overlayReferenceMaterial = new THREE.LineBasicMaterial({
    color: 0xffb454,
    depthTest: false,
    transparent: true,
  });
  private readonly overlayReferencePointMaterial = new THREE.PointsMaterial({
    color: 0xffb454,
    size: 7,
    sizeAttenuation: false,
    depthTest: false,
    transparent: true,
  });
  private readonly overlayPointMaterial = new THREE.PointsMaterial({
    color: 0xf4ff61,
    size: 8,
    sizeAttenuation: false,
    depthTest: false,
    transparent: true,
  });
  private readonly overlayPickedPointMaterial = new THREE.PointsMaterial({
    color: 0xff61c6,
    size: 11,
    sizeAttenuation: false,
    depthTest: false,
    transparent: true,
  });

  /**
   * What a node made, shown through whatever came after it. Violet because the
   * model is already orange and yellow and the highlights magenta: a ghost is a
   * different kind of thing and says so. It writes no depth, so the model shows
   * through it rather than the other way round.
   */
  private readonly faintMaterial = new THREE.MeshStandardMaterial({
    color: 0xa78bfa,
    emissive: 0x2a1d55,
    metalness: 0.0,
    roughness: 0.6,
    transparent: true,
    opacity: 0.35,
    // A ghost usually stands exactly where the body that replaced it stands, so
    // testing depth against it is a coin toss per triangle and looks it. It is
    // a reference laid over the view rather than a thing in the scene, so it
    // neither tests depth nor writes it.
    depthTest: false,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  /**
   * A few faces standing in for a whole result. Nearly solid, because there is
   * little of it and it has to read against the body it is laid over.
   */
  private readonly ghostFaceMaterial = new THREE.MeshStandardMaterial({
    color: 0xa78bfa,
    emissive: 0x2a1d55,
    metalness: 0.0,
    roughness: 0.5,
    transparent: true,
    opacity: 0.85,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });


  private readonly ghostEdgeMaterial = new THREE.LineBasicMaterial({
    color: 0xa78bfa,
    depthTest: false,
  });

  /**
   * Where a section cuts a solid, what shows through the cut is the inside of
   * its far wall: a back face, which nothing else here draws. Hatched in screen
   * space, so the cut reads as a cut whatever colour the body is and however
   * the face behind it is lit.
   */
  private readonly capMaterial = hatchMaterial();
  /** The plane a section keeps the positive side of, or null for the whole model. */
  private section: THREE.Plane | null = null;

  private readonly handleLineMaterial = new THREE.LineBasicMaterial({
    color: 0xff61c6,
    depthTest: false,
    transparent: true,
  });
  private readonly handleMaterial = new THREE.MeshBasicMaterial({
    color: 0xff61c6,
    depthTest: false,
    transparent: true,
  });

  private sketchLine: THREE.LineLoop | THREE.Line | null = null;
  private sketchPoints: THREE.Points | null = null;
  private readonly sketchLineMaterial = new THREE.LineBasicMaterial({ color: 0xf4ff61 });
  private readonly sketchPointMaterial = new THREE.PointsMaterial({
    color: 0xff61c6,
    size: 7,
    sizeAttenuation: false,
  });

  constructor(private readonly container: HTMLElement) {
    this.background = verticalGradient(0x161c48, 0x05061a);
    this.scene.background = this.background;

    // Orthographic, as a CAD viewport is: parallel edges stay parallel, equal
    // lengths measure equal wherever they sit, and nothing is foreshortened by
    // being further away. The depth range is generous because orthographic
    // depth is linear — there is no precision to lose by making it wide, and a
    // model larger than expected is never sliced by the far plane.
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 200_000);
    this.camera.up.set(0, 0, 1);
    // True isometric: from the near-right-top octant with Z up, which draws the
    // three axes 120° apart and foreshortens them equally.
    this.camera.position.copy(ISOMETRIC).multiplyScalar(600);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.domElement.style.display = 'block';
    // Neutral rather than ACES or AgX: those shift the hue of a saturated orange
    // noticeably, and the model's colour is part of how it is told apart from
    // the ghosts and highlights. This one only rolls off the highlights.
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    container.append(this.renderer.domElement);

    this.scene.environment = this.makeStudio();
    this.scene.environmentIntensity = 0.55;

    this.occlusion = new Occlusion(this.scene, this.camera);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.addEventListener('change', () => this.cameraChanged());

    // Lower than before the environment was added, which now does most of the
    // filling in; the lights are left to give the faces their direction.
    this.scene.add(new THREE.HemisphereLight(0xe8ecff, 0x171b45, 0.5));

    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(80, -120, 160);
    this.scene.add(key);
    this.directionalLights.push(key);

    const fill = new THREE.DirectionalLight(0x5cecff, 0.5);
    fill.position.set(-120, 90, 40);
    this.scene.add(fill);
    this.directionalLights.push(fill);

    this.grid.rotation.x = Math.PI / 2;
    this.scene.add(this.grid);

    this.buildDatums();
    this.installPicking();

    // three re-uploads textures and geometry after a lost context comes back,
    // but whatever was rendered into a target is gone: the studio the bodies
    // are lit by, the occlusion laid over them, the tracer's accumulated
    // image. Without this the bodies came back black. A GPU process that
    // crashes takes every context with it.
    this.renderer.domElement.addEventListener('webglcontextrestored', () => {
      this.scene.environment = this.makeStudio();
      this.occlusion.invalidate();
      // Tracing stays off until the page is reloaded. A tracer rebuilt on the
      // restored context drew the bodies with a cross of artefacts along the
      // triangles, where the rasterised view came back exactly as it was.
      if (this.pathTracing !== null || this.pathTracingLoading) {
        console.warn('path tracing is off until the page is reloaded, after a lost GPU context');
      }
      this.pathTracing = null;
      this.tracingSuspended = true;
    });

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();

    this.renderer.setAnimationLoop((time) => {
      const seconds = this.lastFrame === null ? 0 : (time - this.lastFrame) / 1000;
      this.lastFrame = time;
      if (this.motionSource !== null) {
        // Bounded as applyMotion bounds it, or a stalled tab would let the
        // smoothing jump straight to the new value and defeat itself.
        this.motion = smoothMotion(this.motion, this.motionSource(), Math.min(seconds, 0.1));
        this.applyMotion(this.motion, seconds);
      }
      this.controls.update();
      this.draw();
    });
  }

  /**
   * Two passes. The opaque bodies are drawn first, shaded and tone-mapped, and
   * darkened by ambient occlusion worked out from them alone. Then everything
   * else — edges, sketches, ghosts, datums, handles, the grid — is drawn over
   * that exactly as it always was: untouched by occlusion or tone mapping, so
   * its colours keep meaning what they mean, and hidden behind the bodies by
   * the depth they left.
   */
  private draw(): void {
    const renderer = this.renderer;
    const bodies: THREE.Mesh[] = [];
    for (const [key, mesh] of this.meshes) {
      const ghost = this.ghosts.get(key);
      // Dimmed bodies are see-through, and occlusion has no business on those.
      const body =
        mesh.visible &&
        !this.dimmed &&
        this.isBody(key) &&
        ghost !== 'faint' &&
        ghost !== 'faces';
      if (body) {
        mesh.layers.enable(BODY_LAYER);
        bodies.push(mesh);
      } else {
        mesh.layers.disable(BODY_LAYER);
      }
      if (body && this.section !== null && this.kinds.get(key) === 'solid') mesh.layers.enable(CAP_LAYER);
      else mesh.layers.disable(CAP_LAYER);
    }

    this.camera.updateMatrixWorld();
    const cameraEntries = 32;
    const key = [
      ...this.camera.matrixWorld.elements,
      ...this.camera.projectionMatrix.elements,
      ...bodies.map((mesh) => mesh.geometry.id),
    ];
    // Within a tolerance: the controls re-derive the camera from angles every
    // frame, and a camera that has not moved still drifts in the last digit.
    const moved = (value: number, index: number): boolean => {
      const before = this.occlusionKey[index] ?? Number.NaN;
      return !(Math.abs(value - before) <= 1e-9 * (Math.abs(value) + Math.abs(before)) + 1e-12);
    };
    if (key.length !== this.occlusionKey.length || key.some(moved)) {
      this.occlusion.invalidate();
      if (key.slice(0, cameraEntries).some(moved)) this.pathTracing?.cameraMoved();
      this.occlusionKey = key;
    }

    this.camera.layers.set(BODY_LAYER);
    renderer.setRenderTarget(null);
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.render(this.scene, this.camera);

    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    // Without the background, which the occlusion's own pass would otherwise
    // paint into the normals it reads.
    this.scene.background = null;
    if (bodies.length > 0) this.occlusion.apply(renderer, OCCLUSION_STRENGTH);
    // Over the occluded raster, which it replaces once enough samples are in,
    // and under the overlays, which it must not touch.
    // Not while a section is cut: the tracer builds its own scene, uncut.
    if (this.tracingWanted && !this.tracingSuspended && this.section === null) {
      // A tracer that fails stays failed, and the raster carries on.
      this.ensurePathTracing()?.draw(bodies);
    }

    renderer.toneMapping = THREE.NoToneMapping;
    if (this.section !== null) {
      // Over the bodies' depth, which at a cut holds whatever lies beyond the
      // far wall, if anything: the far wall's back face is nearer, so it wins
      // exactly where the cut shows the inside and loses everywhere else. In
      // the overlay half of the frame, so the hatching keeps its colours.
      this.camera.layers.set(CAP_LAYER);
      this.scene.overrideMaterial = this.capMaterial;
      renderer.render(this.scene, this.camera);
      this.scene.overrideMaterial = null;
    }
    this.camera.layers.set(0);
    for (const mesh of bodies) mesh.visible = false;
    renderer.render(this.scene, this.camera);
    for (const mesh of bodies) mesh.visible = true;

    this.scene.background = this.background;
    renderer.autoClear = autoClear;
  }

  /**
   * Path-traces the bodies while the view is still: real occlusion, soft
   * shadows and light bounced between faces, in place of their approximations.
   */
  setPathTracing(enabled: boolean): void {
    this.tracingWanted = enabled;
  }

  pathTracingEnabled(): boolean {
    return this.tracingWanted;
  }

  /** A pixel's traced history, in client coordinates; for the suites. */
  pathTracingHistoryAt(clientX: number, clientY: number): { samples: number; coverage: number } | null {
    return this.pathTracing?.historyAt(clientX, clientY) ?? null;
  }

  /** Samples per pixel in the traced image now on screen; zero when there is none. */
  pathTracingSamples(): number {
    return this.tracingWanted ? (this.pathTracing?.samples ?? 0) : 0;
  }

  /**
   * Whether WebGL is being emulated on the CPU. Tracing there takes seconds a
   * sample and stalls the page, so it is not offered by default.
   */
  softwareRendering(): boolean {
    const gl = this.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(
      info === null ? gl.getParameter(gl.RENDERER) : gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
    );
    return /swiftshader|llvmpipe|softpipe|software/i.test(name);
  }

  /**
   * The tracer, or null until its module has arrived. Fetched the first time
   * it is wanted rather than with the page: it is a fifth of the bundle, and
   * someone who never turns tracing on never needs it.
   */
  private ensurePathTracing(): PathTracing | null {
    if (this.pathTracing !== null || this.pathTracingLoading) return this.pathTracing;
    this.pathTracingLoading = true;
    const studio = this.scene.environment;
    if (studio === null) {
      console.error('the viewport has no studio to trace with');
      return null;
    }
    const intensity = this.scene.environmentIntensity;
    import('./path-tracing.js')
      .then(({ PathTracing }) => {
        this.pathTracing = new PathTracing(
          this.renderer,
          this.camera,
          this.directionalLights,
          studio,
          intensity,
          this.reuseSamples,
        );
      })
      .catch((error: unknown) => {
        // Left marked as loading, so a module that failed once is not fetched
        // again every frame; the rasterised view carries on as it was.
        console.error('the path tracer could not be loaded', error);
      });
    return null;
  }

  /**
   * A soft studio, reflected rather than lit from: it is what gives a face
   * facing away from every light some shape instead of a flat fill colour, and
   * it costs nothing per frame once it is filtered.
   */
  private makeStudio(): THREE.Texture {
    const generator = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    const studio = generator.fromScene(room, 0.04).texture;
    room.dispose();
    generator.dispose();
    return studio;
  }

  /** Whether the bodies' edges are drawn over them. */
  edgesShown(): boolean {
    return this.showEdges;
  }

  gridShown(): boolean {
    return this.grid.visible;
  }

  /**
   * A picture of the model for a design's thumbnail, as PNG bytes: the part of
   * the view below the toolbar, where the camera centres what it frames,
   * cropped to the thumbnail's shape and drawn without the grid.
   *
   * Read straight after drawing, in the same task: the canvas does not keep
   * its buffer, so a read at any other moment could find it cleared.
   */
  async snapshot(width = 320, height = 200): Promise<Uint8Array | null> {
    const gridShown = this.grid.visible;
    this.grid.visible = false;
    let url: string;
    const canvas = this.renderer.domElement;
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    try {
      this.syncCamera();
      this.draw();
      const scale = canvas.width / Math.max(canvas.clientWidth, 1);
      const top = Math.min(this.topInset, canvas.clientHeight * 0.5) * scale;
      const available = { w: canvas.width, h: canvas.height - top };
      const fit = Math.min(available.w / width, available.h / height);
      const w = width * fit;
      const h = height * fit;
      const context = out.getContext('2d');
      if (context === null) return null;
      context.fillStyle = '#080d1f';
      context.fillRect(0, 0, width, height);
      context.drawImage(canvas, (available.w - w) / 2, top + (available.h - h) / 2, w, h, 0, 0, width, height);
      url = out.toDataURL('image/png');
    } finally {
      this.grid.visible = gridShown;
      this.draw();
    }
    const data = url.slice(url.indexOf(',') + 1);
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /** The grid is an overlay, drawn after occlusion and tracing, so nothing under it needs redoing. */
  setGridShown(shown: boolean): void {
    this.grid.visible = shown;
  }

  /**
   * Draws a body's B-rep edges over it, or leaves the shading to show its shape.
   * Only an ordinary body's: an outline that is all there is of a body, a
   * ghost's, and the edges being picked from or already picked stay regardless.
   */
  setEdgesShown(shown: boolean): void {
    if (this.showEdges === shown) return;
    this.showEdges = shown;
    for (const key of this.edgeLines.keys()) this.applyEdgeMaterials(key);
  }

  /** Distinguishes a click from an orbit drag so picking does not fight the camera. */
  private installPicking(): void {
    const canvas = this.renderer.domElement;
    let downX = 0;
    let downY = 0;
    let armed = false;
    let handleMoved = false;

    canvas.addEventListener('pointerdown', (event) => {
      downX = event.clientX;
      downY = event.clientY;
      armed = this.pickingEnabled;

      // The handle takes the gesture before the camera does, or dragging it
      // would orbit the view instead.
      const taken = event.button === 0 ? this.handleAt(event.clientX, event.clientY) : null;
      if (taken !== null) {
        const started = this.beginHandleDrag(taken, event.clientX, event.clientY);
        if (started) {
          // Still a click until it moves: a fillet's arrow stands on the edge
          // last picked, and clicking that edge again is how it is dropped.
          armed = this.pickingEnabled;
          handleMoved = false;
          this.controls.enabled = false;
          canvas.setPointerCapture(event.pointerId);
          event.preventDefault();
        }
      }
    });

    canvas.addEventListener('pointermove', (event) => {
      const drag = this.drag;
      if (drag !== null) {
        if (!handleMoved && Math.hypot(event.clientX - downX, event.clientY - downY) <= 4) return;
        handleMoved = true;
        armed = false;
        const along =
          ((event.clientX - drag.x) * drag.dirX + (event.clientY - drag.y) * drag.dirY) / drag.scale;
        const distance = Math.max(drag.distance + along, drag.handle.minimum ?? -Infinity);
        drag.handle.onDrag(round(distance, HANDLE_STEP));
        return;
      }

      if (this.handleAt(event.clientX, event.clientY) !== null) {
        canvas.style.cursor = 'ns-resize';
        this.setHoveredDatum(null);
        return;
      }

      canvas.style.cursor = '';

      // Not mid-drag: the pointer is orbiting the view, not pointing at things.
      const pointing = this.pickingEnabled && event.buttons === 0;
      this.setHoveredDatum(pointing ? this.datumAt(event.clientX, event.clientY) : null);
      this.setHoveredSketch(
        pointing && this.profilePicking ? (this.sketchAt(event.clientX, event.clientY)?.body ?? null) : null,
      );
      this.setHoveredBody(
        pointing && this.bodyPicking ? this.bodyUnder(event.clientX, event.clientY) : null,
      );
    });

    const release = (event: PointerEvent) => {
      if (this.drag === null) return;
      this.drag = null;
      this.controls.enabled = true;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    canvas.addEventListener('pointerup', (event) => {
      // A click that began in another mode belongs to that mode, even if the
      // mode ended between pointerdown and pointerup.
      const wasArmed = armed;
      armed = false;
      if (!wasArmed || !this.pickingEnabled) return;
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 4) return;

      const rect = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );

      this.raycaster.setFromCamera(ndc, this.camera);

      // While picking edges, a nearby line beats the surface behind it.
      if (this.edgePicking) {
        const edgeHit = this.pickEdge();
        this.edgePickListener?.(edgeHit);
        return;
      }

      // Asked for a profile, a sketch comes before anything drawn over it.
      if (this.profilePicking) {
        const sketch = this.sketchAt(event.clientX, event.clientY);
        if (sketch !== null) {
          this.pickListener?.(sketch);
          return;
        }
      }

      // An origin plane is a thing to click, and it is in front of whatever is
      // behind it or it is not clicked at all.
      const datum = this.datumAt(event.clientX, event.clientY);
      if (datum !== null) {
        if (isDatumAxis(datum)) this.datumListener?.(datum);
        else this.planeNodeListener?.(datum as NodeId);
        return;
      }

      this.pickListener?.(this.faceAt(event.clientX, event.clientY));
    });

    // Right-drag pans the view, so only a right-click that stayed where it was
    // is asking for a menu — and that is not known until the button comes back
    // up. Which is also why the menu is not opened from the contextmenu event:
    // browsers disagree about whether that arrives on the way down or the way
    // up, and on the way down the drag has not happened yet. That event's only
    // job here is to keep the browser's own menu off the model.
    let rightX = 0;
    let rightY = 0;
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 2) return;
      rightX = event.clientX;
      rightY = event.clientY;
    });
    canvas.addEventListener('pointerup', (event) => {
      if (event.button !== 2 || !this.pickingEnabled) return;
      if (Math.hypot(event.clientX - rightX, event.clientY - rightY) > 4) return;
      this.contextListener?.(this.faceAt(event.clientX, event.clientY), event.clientX, event.clientY);
    });
  }

  /** Points the raycaster from the camera through a point on screen. */
  private castRay(clientX: number, clientY: number): void {
    this.syncCamera();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
  }

  /** The body and face under a point, without the click-versus-drag gate. */
  faceAt(clientX: number, clientY: number): FaceHit | null {
    this.syncCamera();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    if (this.profilePicking) {
      const sketch = this.sketchAt(clientX, clientY);
      if (sketch !== null) return sketch;
    }

    const source = this.faceSource === null ? undefined : this.meshes.get(this.faceSource);
    // A mesh drawn as outline is still there to ray-cast against: three does
    // not skip what is hidden, which is what lets a face be picked off a body
    // its preview stands over.
    const targets = source !== undefined ? [source] : this.pickableMeshes();
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (hit === undefined) return null;

    const body = hit.object.userData.body as BodyKey | undefined;
    if (typeof body !== 'string') return null;

    // Three's faceIndex is the triangle index; map it back to the B-rep face.
    const ids = this.faceIds.get(body);
    const triangle = hit.faceIndex;
    const faceIndex =
      triangle !== undefined && triangle !== null && ids !== undefined && triangle < ids.length
        ? (ids[triangle] ?? null)
        : null;

    return { ...this.ownerOf(body), faceIndex };
  }

  /** The body's key alongside the node and port it names, as the hits carry them. */
  private ownerOf(body: BodyKey): { body: BodyKey; nodeId: NodeId; portId: PortId } {
    const { node, port } = bodyOf(body);
    return { body, nodeId: node, portId: port };
  }

  /** Whether the selection takes in this body. */
  private isHighlighted(body: BodyKey): boolean {
    const { nodeId, portId } = this.ownerOf(body);
    const takes = (target: Highlight | null): boolean =>
      target !== null &&
      nodeId === target.node &&
      (target.port === undefined || target.port === portId);
    return takes(this.highlighted);
  }

  /** Whether a dialog has taken this body, or would on a click. */
  private isPicked(body: BodyKey): boolean {
    const { nodeId, portId } = this.ownerOf(body);
    return (
      this.hoveredBody === body ||
      this.pickedBodies.some(
        (target) => nodeId === target.node && (target.port === undefined || target.port === portId),
      )
    );
  }

  onPick(listener: (hit: FaceHit | null) => void): void {
    this.pickListener = listener;
  }

  /**
   * What the viewport is currently showing as the selected plane: one of the
   * three by name, `ghost` for a square drawn for a plane of its own, or
   * nothing.
   */
  selectedPlaneShown(): DatumAxis | 'drawn' | 'ghost' | null {
    if (this.pickedDatum !== null) return isDatumAxis(this.pickedDatum) ? this.pickedDatum : 'drawn';
    return this.planeGhost?.visible === true ? 'ghost' : null;
  }

  /** Whether the origin squares are on screen: a sketch takes them away. */
  datumsShown(): boolean {
    return this.datums.visible;
  }

  /**
   * The origin squares on or off, for a picture: beside a part seen square
   * on, they read as part of it.
   */
  setDatumsShown(shown: boolean): void {
    this.datums.visible = shown;
    this.occlusion.invalidate();
  }

  /** Told which origin plane was clicked, when one was. */
  onPickDatum(listener: (axis: DatumAxis) => void): void {
    this.datumListener = listener;
  }

  /** Told which of the design's other planes was clicked, by the node that makes it. */
  onPickPlaneNode(listener: (nodeId: NodeId) => void): void {
    this.planeNodeListener = listener;
  }

  /**
   * The planes the design makes beyond the origin three, by the node making
   * each. Drawn until told otherwise, and clickable as the origin squares are.
   */
  setDesignPlanes(planes: ReadonlyArray<{ nodeId: NodeId; plane: PlaneValue }>): void {
    const same =
      planes.length === this.designPlaneValues.length &&
      planes.every((entry, index) => {
        const was = this.designPlaneValues[index]!;
        return entry.nodeId === was.nodeId && samePlane(entry.plane, was.plane);
      });
    if (same) return;
    this.designPlaneValues = planes.map((entry) => ({ nodeId: entry.nodeId, plane: entry.plane }));

    for (const holder of [...this.designPlanes.children]) {
      this.designPlanes.remove(holder);
      for (const part of holder.children) (part as THREE.Mesh | THREE.Line).geometry.dispose();
    }
    this.designPlaneFaces.length = 0;

    for (const { nodeId } of this.designPlaneValues) {
      const holder = new THREE.Group();
      const face = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.datumMaterial);
      face.userData.datum = nodeId;
      face.renderOrder = 1;
      const border = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(SQUARE_CORNERS),
        this.datumEdgeMaterial,
      );
      border.userData.datum = nodeId;
      border.renderOrder = 2;
      holder.add(face, border);
      this.designPlanes.add(holder);
      this.designPlaneFaces.push(face);
    }
    this.placeDesignPlanes();
    this.applyDatumMaterials();
  }

  /** The planes drawn beyond the origin three, by node: for a test to ask. */
  designPlanesShown(): NodeId[] {
    return this.designPlanes.visible ? this.designPlaneValues.map((entry) => entry.nodeId) : [];
  }

  /**
   * Where on screen a drawn plane can be clicked, if anywhere: a point inside
   * its square that nothing else is in front of. For tests, which otherwise
   * have to guess where a square landed.
   */
  designPlaneScreenPoint(nodeId: NodeId): { x: number; y: number } | null {
    const index = this.designPlaneValues.findIndex((entry) => entry.nodeId === nodeId);
    const face = this.designPlaneFaces[index];
    if (face === undefined || !this.designPlanes.visible) return null;
    this.syncCamera();
    face.updateMatrixWorld(true);
    const rect = this.renderer.domElement.getBoundingClientRect();
    for (let i = 1; i < 10; i++) {
      for (let j = 1; j < 10; j++) {
        const local = new THREE.Vector3(i / 10 - 0.5, j / 10 - 0.5, 0);
        const world = local.applyMatrix4(face.matrixWorld).project(this.camera);
        if (Math.abs(world.x) > 0.95 || Math.abs(world.y) > 0.95 || world.z > 1) continue;
        const x = rect.left + ((world.x + 1) / 2) * rect.width;
        const y = rect.top + ((1 - world.y) / 2) * rect.height;
        if (this.datumAt(x, y) === nodeId) return { x, y };
      }
    }
    return null;
  }

  /**
   * Sketches come first under the pointer while a profile is asked for. A
   * sketch's lines count as well as its regions: a curve that closes nothing
   * has no region, and is still a profile for a surface.
   */
  setProfilePicking(on: boolean): void {
    this.profilePicking = on;
    if (!on) this.setHoveredSketch(null);
  }

  /** Drawn planes win over the bodies they cross, while a plane is asked for. */
  setPlanePicking(on: boolean): void {
    this.planePicking = on;
  }

  /** The sketch under the pointer, by region or by line. */
  private sketchAt(clientX: number, clientY: number): FaceHit | null {
    const sketches = [...this.meshes]
      .filter(([key]) => this.kinds.get(key) === 'sketch' && !this.outlined.has(key))
      .map(([, mesh]) => mesh);
    const lines = [...this.edgeLines]
      .filter(([key]) => this.kinds.get(key) === 'sketch' && !this.outlined.has(key))
      .map(([, line]) => line);
    if (sketches.length === 0 && lines.length === 0) return null;

    this.castRay(clientX, clientY);
    const previous = this.raycaster.params.Line?.threshold;
    this.raycaster.params.Line = { threshold: this.edgeThreshold() * 1.5 };
    const hit = this.raycaster.intersectObjects([...sketches, ...lines], false)[0];
    if (previous !== undefined) this.raycaster.params.Line = { threshold: previous };
    const body = hit?.object.userData.body as BodyKey | undefined;
    if (typeof body !== 'string') return null;
    return { ...this.ownerOf(body), faceIndex: null };
  }

  /** Lights the sketch under the pointer, so it is plain what a click will take. */
  private setHoveredSketch(body: BodyKey | null): void {
    if (this.hoveredSketch === body) return;
    const previous = this.hoveredSketch;
    this.hoveredSketch = body;
    for (const key of [previous, body]) {
      if (key === null) continue;
      this.applyMaterials(key);
      this.applyEdgeMaterials(key);
    }
  }

  /** Whether the armed operand wants a whole body, so hovering lights one. */
  setBodyPicking(on: boolean, unpickable: ReadonlySet<NodeId> = new Set()): void {
    this.bodyPicking = on;
    this.unpickable = unpickable;
    if (!on) this.setHoveredBody(null);
  }

  /** The bodies a dialog has chosen so far, lit whole while it is up. */
  setPickedBodies(targets: readonly Highlight[]): void {
    const signature = (list: readonly Highlight[]): string =>
      list.map((target) => `${target.node}/${target.port ?? ''}`).join(',');
    if (signature(targets) === signature(this.pickedBodies)) return;
    this.pickedBodies = targets.map((target) => ({ ...target }));
    for (const key of this.meshes.keys()) this.applyMaterials(key);
  }

  /** A solid or a sheet under the pointer: what a click would hand a body operand. */
  private bodyUnder(clientX: number, clientY: number): BodyKey | null {
    if (this.datumAt(clientX, clientY) !== null) return null;
    const hit = this.faceAt(clientX, clientY);
    if (hit === null || !this.isBody(hit.body) || this.unpickable.has(hit.nodeId)) return null;
    return hit.body;
  }

  private setHoveredBody(body: BodyKey | null): void {
    if (this.hoveredBody === body) return;
    const previous = this.hoveredBody;
    this.hoveredBody = body;
    for (const key of [previous, body]) if (key !== null) this.applyMaterials(key);
  }

  /**
   * What the overlay pass is tinting, for a test to ask: the bodies lit whole
   * as selected, those lit whole as a dialog's picks, and the faces lit on
   * their own, as `body#face`.
   */
  tintsShown(): { whole: BodyKey[]; picked: BodyKey[]; faces: string[] } {
    const whole: BodyKey[] = [];
    const picked: BodyKey[] = [];
    const faces: string[] = [];
    for (const [key, overlay] of this.tints) {
      if (!overlay.visible) continue;
      const lit = this.faces.get(key) ?? [];
      const groups = overlay.geometry.groups;
      const covers = (slot: number): boolean => {
        const count = groups.filter((group) => group.materialIndex === slot).length;
        return count > 0 && (lit.length === 0 || count === lit.length);
      };
      if (covers(0)) whole.push(key);
      if (covers(3)) picked.push(key);
      for (const group of groups) {
        if (group.materialIndex !== 1) continue;
        const index = lit.findIndex((face) => face.triangleStart * 3 === group.start);
        faces.push(`${key}#${index}`);
      }
    }
    return { whole: whole.sort(), picked: picked.sort(), faces: faces.sort() };
  }

  /** The edge lit by the pointer or by the dialog's list, for a test to ask. */
  hoveredEdgeShown(): EdgeHit | null {
    return this.hoveredEdge;
  }

  /** The body lit by the pointer, for a test to ask. */
  hoveredBodyShown(): BodyKey | null {
    return this.hoveredBody;
  }

  /** The sketch lit by the pointer, for a test to ask. */
  hoveredSketchShown(): BodyKey | null {
    return this.hoveredSketch;
  }

  /** A right-click that stayed put, and what it landed on. */
  onContextPick(
    listener: (hit: FaceHit | null, clientX: number, clientY: number) => void,
  ): void {
    this.contextListener = listener;
  }

  // -------------------------------------------------------- origin planes

  /**
   * The three planes through the origin, drawn as squares.
   *
   * A model has to start somewhere, and before there is a face to sketch on the
   * only somewheres are these. Drawing them is what makes them clickable rather
   * than a thing you have to know to make from a menu.
   *
   * They are built once, at one unit across, and scaled to suit whatever is in
   * the scene: a square that is always the same size in millimetres is either
   * lost inside a large model or swamps a small one.
   */
  private buildDatums(): void {
    const square = new THREE.PlaneGeometry(1, 1);
    const outline = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-0.5, -0.5, 0),
      new THREE.Vector3(0.5, -0.5, 0),
      new THREE.Vector3(0.5, 0.5, 0),
      new THREE.Vector3(-0.5, 0.5, 0),
      new THREE.Vector3(-0.5, -0.5, 0),
    ]);

    // A plane geometry faces +Z; the other two are that one turned onto its
    // side, so each ends up holding the pair of axes it is named for.
    const turns: Array<{ axis: DatumAxis; rotate: (object: THREE.Object3D) => void }> = [
      { axis: 'xy', rotate: () => {} },
      { axis: 'xz', rotate: (object) => object.rotateX(Math.PI / 2) },
      { axis: 'yz', rotate: (object) => object.rotateY(Math.PI / 2) },
    ];

    for (const turn of turns) {
      const holder = new THREE.Group();
      turn.rotate(holder);

      const face = new THREE.Mesh(square, this.datumMaterial);
      face.userData.datum = turn.axis;
      face.renderOrder = 1;
      holder.add(face);
      this.datumFaces.push(face);

      const border = new THREE.Line(outline, this.datumEdgeMaterial);
      border.userData.datum = turn.axis;
      border.renderOrder = 2;
      holder.add(border);

      this.datums.add(holder);
    }

    this.scene.add(this.datums);
    this.scene.add(this.designPlanes);
    this.sizeDatums();
  }

  /** Keeps the squares in proportion with whatever the scene holds. */
  private sizeDatums(): void {
    const radius = this.sceneRadius();
    const size = Math.max(radius * 0.4, 20);
    this.datums.scale.setScalar(size);
    this.placeDesignPlanes();
    const reach = Math.max(radius * OCCLUSION_REACH, 0.5);
    this.occlusion.setReach(reach);
  }

  /**
   * Which plane a pointer is over, if any: an origin plane by its axes, any
   * other by the node that makes it.
   */
  private datumAt(clientX: number, clientY: number): string | null {
    if (!this.datums.visible) return null;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.syncCamera();
    this.raycaster.setFromCamera(ndc, this.camera);

    // The squares first, because there are three of them and this runs on every
    // movement of the pointer. Only once one is under the cursor is it worth
    // asking the model — which may be hundreds of thousands of triangles —
    // whether it is in front of it.
    const squares = this.designPlanes.visible
      ? [...this.datumFaces, ...this.designPlaneFaces]
      : this.datumFaces;
    const datum = this.raycaster.intersectObjects(squares, false)[0];
    if (datum === undefined) return null;

    // A body in front of a plane wins: the square is behind it, and so is the
    // click. Otherwise a plane through a solid would take every click on it.
    const solid = this.raycaster.intersectObjects(this.pickableMeshes(), false)[0];
    if (solid !== undefined && solid.distance < datum.distance) return null;
    // One of the design's planes is laid across the bodies, so it is in front
    // of some of every body it passes through. Over a body it is taken only
    // when a plane is what is wanted; otherwise the body is, and the plane is
    // there to click where it reaches past them.
    const mark = datum.object.userData.datum;
    if (solid !== undefined && typeof mark === 'string' && !isDatumAxis(mark) && !this.planePicking) {
      return null;
    }

    return typeof mark === 'string' ? mark : null;
  }

  /** Lights up the square under the pointer, so it is obvious it can be taken. */
  private setHoveredDatum(axis: string | null): void {
    if (this.hoveredDatum === axis) return;
    this.hoveredDatum = axis;
    this.applyDatumMaterials();
  }

  /** The pointer wins over the selection: hovering is about to change it. */
  private applyDatumMaterials(): void {
    const lit = this.hoveredDatum ?? this.pickedDatum;

    for (const holder of [...this.datums.children, ...this.designPlanes.children]) {
      for (const part of holder.children) {
        const on = part.userData.datum === lit;
        if ((part as THREE.Mesh).isMesh === true) {
          (part as THREE.Mesh).material = on ? this.datumHoverMaterial : this.datumMaterial;
        } else {
          (part as THREE.Line).material = on ? this.datumEdgeHoverMaterial : this.datumEdgeMaterial;
        }
      }
    }
  }

  /**
   * Shows the plane a selected node stands for.
   *
   * A plane node makes no geometry, so selecting one used to change nothing on
   * screen — the one kind of node whose whole purpose is a place in space, and
   * the only one that said nothing about where. One of the three at the origin
   * lights up the square already drawn for it; anything else — an offset plane,
   * a face's plane — gets a square of its own, drawn where it actually is.
   */
  setSelectedPlane(plane: PlaneValue | null): void {
    // A plane already drawn — one of the origin three, or one the design
    // makes — is lit where it is rather than drawn a second time over itself.
    const axis = plane === null ? null : datumMatching(plane);
    const drawn =
      plane === null || axis !== null
        ? null
        : (this.designPlaneValues.find((entry) => samePlane(entry.plane, plane))?.nodeId ?? null);
    const mark = axis ?? drawn;
    if (mark !== this.pickedDatum) {
      this.pickedDatum = mark;
      this.applyDatumMaterials();
    }

    if (plane === null) {
      if (this.planeGhost !== null) this.planeGhost.visible = false;
      return;
    }

    if (this.planeGhost === null) {
      const holder = new THREE.Group();
      const face = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.datumHoverMaterial);
      face.renderOrder = 1;
      const border = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(SQUARE_CORNERS),
        this.datumEdgeHoverMaterial,
      );
      border.renderOrder = 2;
      const xray = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.planeXrayMaterial);
      xray.renderOrder = 1;
      const hidden = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(SQUARE_CORNERS),
        this.planeXrayEdgeMaterial,
      );
      hidden.computeLineDistances();
      hidden.renderOrder = 2;
      xray.userData.xray = true;
      hidden.userData.xray = true;
      holder.add(face, border, xray, hidden);
      this.planeGhost = holder;
      this.scene.add(holder);
    }

    // A square already drawn is lit as picked; all it needs from here is the
    // part of it a body hides.
    for (const part of this.planeGhost.children) {
      part.visible = mark === null || part.userData.xray === true;
    }

    this.planeGhost.visible = true;
    this.placeSquare(this.planeGhost, plane, axis === null);
  }

  /**
   * Puts a unit square on a plane. An origin plane's square is drawn at the
   * origin. Any other plane is shown across what the scene holds: centred on
   * the middle of the bodies, moved onto the plane, and as wide as they are,
   * so where it would cut them can be read off the screen. A square of a fixed
   * size at the plane's own origin covered a corner and said little.
   */
  private placeSquare(holder: THREE.Object3D, plane: PlaneValue, acrossBodies: boolean): void {
    const xAxis = new THREE.Vector3(plane.xAxis.x, plane.xAxis.y, plane.xAxis.z).normalize();
    const normal = new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z).normalize();
    const yAxis = planeYAxis(plane);

    const box = new THREE.Box3();
    for (const mesh of this.meshes.values()) box.expandByObject(mesh);
    let at = new THREE.Vector3(plane.origin.x, plane.origin.y, plane.origin.z);
    let size = this.datums.scale.x;
    if (acrossBodies && !box.isEmpty()) {
      const centre = box.getCenter(new THREE.Vector3());
      const off = centre.clone().sub(at).dot(normal);
      at = centre.sub(normal.clone().multiplyScalar(off));
      size = Math.max(box.getSize(new THREE.Vector3()).length() * 1.1, size);
    }
    holder.position.copy(at);
    holder.setRotationFromMatrix(
      new THREE.Matrix4().makeBasis(
        xAxis,
        new THREE.Vector3(yAxis.x, yAxis.y, yAxis.z).normalize(),
        normal,
      ),
    );
    holder.scale.setScalar(size);
  }

  /** Lays each of the design's planes across the bodies as they now stand. */
  private placeDesignPlanes(): void {
    for (const [index, entry] of this.designPlaneValues.entries()) {
      const holder = this.designPlanes.children[index];
      if (holder !== undefined) this.placeSquare(holder, entry.plane, true);
    }
  }

  onEdgePick(listener: (hit: EdgeHit | null) => void): void {
    this.edgePickListener = listener;
  }

  /**
   * Line picking needs a world-space tolerance, and "close enough to click" is a
   * screen distance, so the threshold is scaled from how big the model is.
   */
  private edgeThreshold(): number {
    const box = new THREE.Box3();
    for (const mesh of this.meshes.values()) box.expandByObject(mesh);
    if (box.isEmpty()) return 1;
    return Math.max(box.getSize(new THREE.Vector3()).length() * 0.006, 1e-4);
  }

  /** Which bodies are only an outline of what comes after the point looked at. */
  setOutlined(bodies: readonly BodyKey[]): void {
    this.outlined = new Set(bodies);
  }

  private pickableMeshes(): THREE.Object3D[] {
    return [...this.meshes]
      .filter(([key]) => !this.outlined.has(key))
      .map(([, mesh]) => mesh);
  }

  private pickEdge(): EdgeHit | null {
    // Only bodies have edges worth filleting; a profile's outline sitting in the
    // same place would otherwise swallow the click.
    const lines = [...this.edgeLines]
      .filter(([key]) => this.isBody(key))
      .filter(([key]) => !this.outlined.has(key))
      .filter(([key]) => this.edgeSource === null || key === this.edgeSource)
      .map(([, lines]) => lines);
    if (lines.length === 0) return null;

    const previous = this.raycaster.params.Line?.threshold;
    this.raycaster.params.Line = { threshold: this.edgeThreshold() };
    const hits = this.raycaster.intersectObjects(lines, false);
    if (previous !== undefined) this.raycaster.params.Line = { threshold: previous };

    const hit = hits[0];
    if (hit === undefined) return null;

    const body = hit.object.userData.body as BodyKey | undefined;
    if (typeof body !== 'string') return null;

    // Three reports the segment index; map it back to the B-rep edge that owns it.
    const segment = hit.index === undefined || hit.index === null ? null : Math.floor(hit.index / 2);
    if (segment === null) return null;

    const edges = this.edges.get(body) ?? [];
    for (const [index, edge] of edges.entries()) {
      if (segment >= edge.segmentStart && segment < edge.segmentStart + edge.segmentCount) {
        return { ...this.ownerOf(body), edgeIndex: index };
      }
    }
    return null;
  }

  /** Turns on line picking and makes the edges legible while it is on. */
  setEdgePicking(enabled: boolean): void {
    if (this.edgePicking === enabled) return;
    this.edgePicking = enabled;
    this.edgeMaterial.color.set(enabled ? 0x5a63b0 : 0x2a2f63);
    if (!enabled) this.hoveredEdge = null;
    // Both ways: edges hidden by the overlay toggle come back while they are
    // being picked from.
    for (const key of this.edgeLines.keys()) this.applyEdgeMaterials(key);
  }

  setHoveredEdge(hit: EdgeHit | null): void {
    const same =
      this.hoveredEdge?.body === hit?.body && this.hoveredEdge?.edgeIndex === hit?.edgeIndex;
    if (same) return;

    const previous = this.hoveredEdge;
    this.hoveredEdge = hit;
    if (previous !== null) this.applyEdgeMaterials(previous.body);
    if (hit !== null) this.applyEdgeMaterials(hit.body);
  }

  /** The edges currently in a selection, drawn so the user can see the set grow. */
  /**
   * Bodies to draw some way other than the ordinary one.
   *
   * A feature's preview sits exactly on top of the body it was made from, so
   * showing both solid means two surfaces fighting over the same pixels: the
   * one underneath is only needed for its edges, so 'edges' is all it draws.
   * A body shown because its node was clicked is 'faint' — visible through what
   * replaced it, and plainly not the model itself.
   */
  setGhosts(modes: ReadonlyMap<BodyKey, GhostMode>): void {
    const same =
      modes.size === this.ghosts.size &&
      [...modes].every(([key, mode]) => this.ghosts.get(key) === mode);
    if (same) return;

    const touched = new Set([...this.ghosts.keys(), ...modes.keys()]);
    this.ghosts = new Map(modes);
    for (const key of touched) {
      const mesh = this.meshes.get(key);
      if (mesh !== undefined) {
        const mode = this.ghosts.get(key);
        mesh.visible = mode !== 'edges';
        mesh.renderOrder =
          mode === 'faint' || mode === 'faces' ? 3 : this.kinds.get(key) === 'sketch' ? 1 : 0;
      }
      this.applyMaterials(key);
      this.applyEdgeMaterials(key);
    }
  }

  /** Restrict face picking to one body, so a preview cannot swallow the clicks. */
  setFaceSource(body: BodyKey | null): void {
    this.faceSource = body;
  }

  /** Restrict edge picking to one body, so a preview cannot swallow the clicks. */
  setEdgeSource(body: BodyKey | null): void {
    this.edgeSource = body;
  }

  setChosenEdges(body: BodyKey, indices: readonly number[]): void {
    if (indices.length === 0) this.chosenEdges.delete(body);
    else this.chosenEdges.set(body, new Set(indices));
    this.applyEdgeMaterials(body);
  }

  clearChosenEdges(): void {
    const touched = [...this.chosenEdges.keys()];
    this.chosenEdges.clear();
    for (const key of touched) this.applyEdgeMaterials(key);
  }

  edgesOf(body: BodyKey): readonly EdgeInfo[] | undefined {
    return this.edges.get(body);
  }

  /** Where a model point lands on screen, in client coordinates. */
  screenPositionOf(point: Vec3): { x: number; y: number } {
    this.syncCamera();
    const projected = new THREE.Vector3(point.x, point.y, point.z).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + ((projected.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - projected.y) / 2) * rect.height,
    };
  }

  /**
   * Brings the camera's matrices up to date before anything is measured against
   * them. Moving the camera sets where it is, and only drawing works out what
   * that means for where things land on screen — so asking in between, which is
   * exactly what happens when a sketch is opened and its dimensions are placed,
   * would otherwise be answered from the view before last.
   */
  private syncCamera(): void {
    this.camera.updateMatrixWorld();
  }

  /** Hit-test for hover, without the click-versus-drag gate that picking uses. */
  edgeAt(clientX: number, clientY: number): EdgeHit | null {
    this.syncCamera();
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.pickEdge();
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  // ------------------------------------------------------------ drag handle

  /**
   * An arrow along an axis that can be dragged to set a distance.
   *
   * It is drawn without depth testing and hit-tested in screen space, because
   * the thing it sets the size of is usually sitting on top of it.
   */
  setDragHandle(handle: DragHandle | null): void {
    this.setDragHandles(handle === null ? [] : [handle]);
  }

  /**
   * Several at once: three along X, Y and Z is a move gizmo, and it is the same
   * arrow drawn three times rather than a thing of its own.
   */
  setDragHandles(handles: readonly DragHandle[]): void {
    this.handles = [...handles];
    this.redrawHandles();
  }

  /** How far out a stalked arrow starts, before its own distance is added. */
  private stalkLength(): number {
    return Math.max(this.sceneRadius() * 0.5, 5);
  }

  /** Where an arrow's head sits in the world. */
  private headOf(handle: DragHandle): THREE.Vector3 {
    const from = new THREE.Vector3(handle.origin.x, handle.origin.y, handle.origin.z);
    const axis = new THREE.Vector3(
      handle.direction.x,
      handle.direction.y,
      handle.direction.z,
    ).normalize();
    const reach = (handle.stalk === true ? this.stalkLength() : 0) + handle.distance;
    return from.add(axis.multiplyScalar(reach));
  }

  private redrawHandles(): void {
    for (const object of this.handleObjects) {
      this.scene.remove(object);
      object.geometry.dispose();
    }
    this.handleObjects = [];
    for (const material of this.handleMaterials) material.dispose();
    this.handleMaterials = [];

    // The head is sized against the model, so it stays grabbable at any zoom.
    const size = Math.max(this.sceneRadius() * 0.1, 1);

    for (const handle of this.handles) {
      const from = new THREE.Vector3(handle.origin.x, handle.origin.y, handle.origin.z);
      const to = this.headOf(handle);
      const along = to.clone().sub(from);

      let lineMaterial: THREE.Material = this.handleLineMaterial;
      let headMaterial: THREE.Material = this.handleMaterial;
      if (handle.colour !== undefined) {
        lineMaterial = new THREE.LineBasicMaterial({ color: handle.colour, depthTest: false, transparent: true });
        headMaterial = new THREE.MeshBasicMaterial({ color: handle.colour, depthTest: false, transparent: true });
        this.handleMaterials.push(lineMaterial, headMaterial);
      }

      const shaft = new THREE.BufferGeometry().setFromPoints([from, to]);
      const line = new THREE.Line(shaft, lineMaterial);
      line.renderOrder = 8;
      this.scene.add(line);
      this.handleObjects.push(line);

      const head = new THREE.Mesh(new THREE.ConeGeometry(size * 0.5, size * 1.6, 16), headMaterial);
      head.position.copy(to);
      head.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        along.lengthSq() === 0
          ? new THREE.Vector3(
              handle.direction.x,
              handle.direction.y,
              handle.direction.z,
            ).normalize()
          : along.clone().normalize(),
      );
      head.renderOrder = 9;
      this.scene.add(head);
      this.handleObjects.push(head);
    }
  }

  /** The arrow a pointer at this position has hold of: the nearest head in reach. */
  private handleAt(clientX: number, clientY: number): DragHandle | null {
    let nearest: DragHandle | null = null;
    let best = HANDLE_GRAB;

    for (const handle of this.handles) {
      const head = this.headOf(handle);
      const at = this.screenPositionOf({ x: head.x, y: head.y, z: head.z });
      const away = Math.hypot(at.x - clientX, at.y - clientY);
      if (away > best) continue;
      best = away;
      nearest = handle;
    }
    return nearest;
  }

  private sceneRadius(): number {
    const box = new THREE.Box3();
    for (const mesh of this.meshes.values()) box.expandByObject(mesh);
    return box.isEmpty() ? 60 : box.getSize(new THREE.Vector3()).length() / 2;
  }

  /** Where the handle's head is on screen, for deciding whether a click took it. */
  handleScreenPosition(): { x: number; y: number } | null {
    const positions = this.handleScreenPositions();
    return positions[0] ?? null;
  }

  /** Where every arrow's head is on screen, in the order they were given. */
  handleScreenPositions(): Array<{ x: number; y: number }> {
    return this.handles.map((handle) => {
      const head = this.headOf(handle);
      return this.screenPositionOf({ x: head.x, y: head.y, z: head.z });
    });
  }

  /**
   * Takes hold of the handle, in the terms the drag will be measured in.
   *
   * The axis is followed on screen rather than in the world. Measuring where a
   * cursor ray passes closest to the axis is exact but useless in practice: an
   * axis pointing near the camera turns a few pixels into tens of millimetres,
   * and that is the common case — the edge you rounded is the one facing you.
   * On screen, an axis pointing at the camera is simply short, so it barely
   * moves, which is the right answer and a stable one.
   */
  private beginHandleDrag(handle: DragHandle, clientX: number, clientY: number): boolean {
    const axis = new THREE.Vector3(
      handle.direction.x,
      handle.direction.y,
      handle.direction.z,
    ).normalize();

    // Measured over a span of the model, not one millimetre, so the direction
    // does not come from the difference of two nearly equal projections.
    const probe = Math.max(this.sceneRadius() * 0.5, 1);
    const from = new THREE.Vector3(handle.origin.x, handle.origin.y, handle.origin.z);
    const to = from.clone().add(axis.clone().multiplyScalar(probe));

    const a = this.screenPositionOf({ x: from.x, y: from.y, z: from.z });
    const b = this.screenPositionOf({ x: to.x, y: to.y, z: to.z });
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const pixels = Math.hypot(dx, dy);

    // Nothing to drag along: the axis has no length on screen at all.
    if (pixels < 1) return false;

    // How long that span looks when laid square to the camera. An axis pointing
    // near the camera is far shorter than that, and dividing by what is left
    // turns a few pixels into tens of millimetres. So the rate is floored at
    // the square-on rate: a drag never moves the number faster than it would if
    // the axis were facing you. Foreshortening had already taken the one-to-one
    // mapping away; this keeps what is left aimable.
    const reference = this.screenSpan(from, axis, probe);
    const scale = Math.max(pixels, reference) / probe;

    this.drag = {
      handle,
      x: clientX,
      y: clientY,
      distance: handle.distance,
      dirX: dx / pixels,
      dirY: dy / pixels,
      scale,
    };
    return true;
  }

  /** Pixels a span covers when laid square to the camera, across the axis. */
  private screenSpan(from: THREE.Vector3, axis: THREE.Vector3, probe: number): number {
    const view = this.camera.getWorldDirection(new THREE.Vector3());
    let across = new THREE.Vector3().crossVectors(view, axis);
    if (across.lengthSq() < 1e-8) across = new THREE.Vector3().crossVectors(view, this.camera.up);
    across.normalize();

    const a = this.screenPositionOf({ x: from.x, y: from.y, z: from.z });
    const to = from.clone().add(across.multiplyScalar(probe));
    const b = this.screenPositionOf({ x: to.x, y: to.y, z: to.z });
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  // ------------------------------------------------------------ sketch mode

  setPickingEnabled(enabled: boolean): void {
    this.pickingEnabled = enabled;
  }

  /** The camera's zoom, for anything that wants to watch it change. */
  get zoom(): number {
    return this.camera.zoom;
  }

  /** Look straight down a plane's normal, with the plane's V axis pointing up. */
  alignToPlane(plane: PlaneValue): void {
    // Only the first alignment saves: a session that re-enters mid-edit must
    // not overwrite the view the person actually came from.
    if (this.savedView === null) {
      this.savedView = {
        position: this.camera.position.clone(),
        target: this.controls.target.clone(),
        up: this.camera.up.clone(),
        zoom: this.camera.zoom,
        height: this.viewHeight,
      };
    }

    const origin = new THREE.Vector3(plane.origin.x, plane.origin.y, plane.origin.z);
    const normal = new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z);
    const up = planeYAxis(plane);

    const box = new THREE.Box3();
    for (const mesh of this.meshes.values()) box.expandByObject(mesh);
    // Room to work in: a sketch is usually drawn a little larger than what it
    // is drawn on, and dimensions sit outside the shape besides.
    const span = (box.isEmpty() ? 120 : box.getSize(new THREE.Vector3()).length()) * 1.5;

    this.camera.up.set(up.x, up.y, up.z);
    this.controls.target.copy(origin);
    this.camera.position.copy(origin).add(normal.multiplyScalar(Math.max(span * 4, 500)));
    this.camera.zoom = 1;
    this.viewHeight = this.uncovered(this.heightFor(span));
    this.applyFrustum();
    this.controls.enableRotate = false;
    this.controls.update();
  }

  /**
   * Hands the camera back to wherever it was before the sketch.
   *
   * Without this, leaving a sketch leaves you looking straight down its plane,
   * where a body extruded from it is exactly the outline you drew and nothing
   * appears to have happened.
   */
  releasePlaneAlignment(): void {
    const saved = this.savedView;
    this.savedView = null;
    this.controls.enableRotate = true;

    if (saved === null) {
      this.camera.up.set(0, 0, 1);
    } else {
      this.camera.up.copy(saved.up);
      this.camera.position.copy(saved.position);
      this.controls.target.copy(saved.target);
      this.camera.zoom = saved.zoom;
      this.viewHeight = saved.height;
      this.applyFrustum();
    }

    this.controls.update();
  }

  /** Where a screen position lands on the plane, in the plane's own U/V axes. */
  planePoint(clientX: number, clientY: number, plane: PlaneValue): { u: number; v: number } | null {
    this.syncCamera();
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);

    const normal = new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z);
    const origin = new THREE.Vector3(plane.origin.x, plane.origin.y, plane.origin.z);
    const mathPlane = new THREE.Plane(normal, -normal.dot(origin));

    const hit = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(mathPlane, hit) === null) return null;

    const relative = hit.sub(origin);
    const yAxis = planeYAxis(plane);
    return {
      u: relative.x * plane.xAxis.x + relative.y * plane.xAxis.y + relative.z * plane.xAxis.z,
      v: relative.x * yAxis.x + relative.y * yAxis.y + relative.z * yAxis.z,
    };
  }

  setSketchPreview(points: readonly Vec3[], closed: boolean): void {
    this.clearSketchPreview();
    if (points.length === 0) return;

    const flat = new Float32Array(points.length * 3);
    points.forEach((point, index) => {
      flat[index * 3] = point.x;
      flat[index * 3 + 1] = point.y;
      flat[index * 3 + 2] = point.z;
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(flat, 3));

    if (points.length > 1) {
      this.sketchLine = closed
        ? new THREE.LineLoop(geometry, this.sketchLineMaterial)
        : new THREE.Line(geometry, this.sketchLineMaterial);
      this.sketchLine.renderOrder = 4;
      this.scene.add(this.sketchLine);
    }

    this.sketchPoints = new THREE.Points(geometry, this.sketchPointMaterial);
    this.sketchPoints.renderOrder = 5;
    this.scene.add(this.sketchPoints);
  }

  /**
   * The sketch being edited: its entities, and which of them are picked. Drawn
   * as its own overlay so it can be hit-tested and highlighted independently of
   * the solved profile the worker sends back.
   */
  setSketchOverlay(
    segments: ReadonlyArray<{ points: readonly Vec3[]; selected: boolean; reference?: boolean }>,
    vertices: ReadonlyArray<{ at: Vec3; selected: boolean; reference?: boolean }>,
  ): void {
    this.clearSketchOverlay();

    type Style = 'drawn' | 'picked' | 'reference';
    const styleOf = (entry: { selected: boolean; reference?: boolean }): Style =>
      entry.selected ? 'picked' : entry.reference === true ? 'reference' : 'drawn';
    const styles: Style[] = ['reference', 'drawn', 'picked'];

    for (const group of styles) {
      const flat: number[] = [];
      for (const segment of segments) {
        if (styleOf(segment) !== group) continue;
        for (let i = 0; i + 1 < segment.points.length; i++) {
          const a = segment.points[i]!;
          const b = segment.points[i + 1]!;
          flat.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
      }
      if (flat.length === 0) continue;

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(flat), 3));
      const lines = new THREE.LineSegments(
        geometry,
        group === 'picked'
          ? this.overlayPickedMaterial
          : group === 'reference'
            ? this.overlayReferenceMaterial
            : this.overlayMaterial,
      );
      lines.renderOrder = 6;
      this.overlay.push(lines);
      this.scene.add(lines);
    }

    for (const group of styles) {
      const flat: number[] = [];
      for (const vertex of vertices) {
        if (styleOf(vertex) !== group) continue;
        flat.push(vertex.at.x, vertex.at.y, vertex.at.z);
      }
      if (flat.length === 0) continue;

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(flat), 3));
      const points = new THREE.Points(
        geometry,
        group === 'picked'
          ? this.overlayPickedPointMaterial
          : group === 'reference'
            ? this.overlayReferencePointMaterial
            : this.overlayPointMaterial,
      );
      points.renderOrder = 7;
      this.overlay.push(points);
      this.scene.add(points);
    }
  }

  /**
   * The dimensions drawn on the sketch: witness lines, arrowheads and all.
   *
   * Only the lines. The numbers are laid over the canvas as text by whoever is
   * editing the sketch, because a number you can type into beats one baked into
   * the scene.
   */
  setSketchAnnotations(
    lines: ReadonlyArray<readonly [Vec3, Vec3]>,
    picked: ReadonlyArray<readonly [Vec3, Vec3]> = [],
  ): void {
    this.clearSketchAnnotations();

    for (const group of [
      { lines, material: this.annotationMaterial },
      { lines: picked, material: this.annotationPickedMaterial },
    ]) {
      if (group.lines.length === 0) continue;

      const flat = new Float32Array(group.lines.length * 6);
      group.lines.forEach(([from, to], index) => {
        flat.set([from.x, from.y, from.z, to.x, to.y, to.z], index * 6);
      });

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(flat, 3));

      const object = new THREE.LineSegments(geometry, group.material);
      object.renderOrder = 8;
      this.annotations.push(object);
      this.scene.add(object);
    }
  }

  private clearSketchAnnotations(): void {
    for (const object of this.annotations) {
      this.scene.remove(object);
      object.geometry.dispose();
    }
    this.annotations.length = 0;
  }

  clearSketchOverlay(): void {
    for (const object of this.overlay) {
      this.scene.remove(object);
      object.geometry.dispose();
    }
    this.overlay.length = 0;
    this.clearSketchAnnotations();
  }

  /**
   * Called whenever the view moves, for anything laid over the canvas in screen
   * positions that have to follow it.
   */
  onCameraChange(listener: () => void): () => void {
    this.cameraListeners.add(listener);
    return () => this.cameraListeners.delete(listener);
  }

  private cameraChanged(): void {
    for (const listener of this.cameraListeners) listener();
  }

  /** How far a click may miss, in model units, for a given screen slack. */
  pickTolerance(plane: PlaneValue, pixels: number): number {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const centre = this.planePoint(rect.left + rect.width / 2, rect.top + rect.height / 2, plane);
    const offset = this.planePoint(
      rect.left + rect.width / 2 + pixels,
      rect.top + rect.height / 2,
      plane,
    );
    if (centre === null || offset === null) return 1;
    return Math.max(Math.hypot(offset.u - centre.u, offset.v - centre.v), 1e-6);
  }

  clearSketchPreview(): void {
    if (this.sketchLine !== null) {
      this.scene.remove(this.sketchLine);
      this.sketchLine = null;
    }
    if (this.sketchPoints !== null) {
      this.scene.remove(this.sketchPoints);
      this.sketchPoints.geometry.dispose();
      this.sketchPoints = null;
    }
  }

  setDimmed(dimmed: boolean): void {
    this.dimmed = dimmed;
    // Not while drawing: the sketch is on a plane of its own, and three more
    // through the middle of it are in the way rather than of use.
    this.datums.visible = !dimmed;
    this.designPlanes.visible = !dimmed;
    if (this.planeGhost !== null) this.planeGhost.visible = this.planeGhost.visible && !dimmed;
    if (dimmed) this.setHoveredDatum(null);

    for (const material of this.solidMaterials.values()) dimMaterial(material, dimmed);
    // Faded with the bodies, or a highlight would stand out solid over a
    // body that has all but disappeared.
    for (const [material, opacity] of this.tintOpacity) {
      material.opacity = dimmed ? opacity * 0.35 : opacity;
    }
  }

  private baseMaterial(key: BodyKey): THREE.Material {
    // Noted even for a ghost, which does not show it, so that asking again
    // with nothing changed does not redo the ghost's materials every time.
    const colour = this.colourSource(key);
    this.drawnColours.set(key, colour);
    // A ghost is not the model, so it does not take the model's colours.
    if (this.ghosts.get(key) === 'faint') return this.faintMaterial;


    // A sketch is an overlay already and takes its highlight as a material; a
    // solid's highlight is a tint over it (see `tints`).
    const isSketch = this.kinds.get(key) === 'sketch';
    if (isSketch) {
      const lit = this.isHighlighted(key) || this.hoveredSketch === key;
      return lit ? this.sketchHighlightMaterial : this.sketchMaterial;
    }
    return this.kinds.get(key) === 'sheet' ? this.sheetMaterialIn(colour) : this.solidMaterialIn(colour);
  }

  private solidMaterialIn(colour: string): THREE.MeshStandardMaterial {
    let material = this.solidMaterials.get(colour);
    if (material === undefined) {
      material = new THREE.MeshStandardMaterial({ color: colour, metalness: 0.0, roughness: 0.45 });
      dimMaterial(material, this.dimmed);
      this.solidMaterials.set(colour, material);
    }
    return material;
  }

  private sheetMaterialIn(colour: string): THREE.MeshStandardMaterial {
    let material = this.sheetMaterials.get(colour);
    if (material === undefined) {
      material = sheetMaterial(new THREE.Color(colour).getHex(), 0x7d8fb8);
      this.sheetMaterials.set(colour, material);
    }
    return material;
  }

  /**
   * Says what colour each body is. Asked again for every body on screen, and
   * only a body whose answer changed is given a new material.
   */
  setColours(source: (key: BodyKey) => string): void {
    this.colourSource = source;
    for (const key of this.meshes.keys()) {
      if (!this.isBody(key)) continue;
      if (this.drawnColours.get(key) === source(key)) continue;
      this.applyMaterials(key);
    }
  }

  /** The colour a body is drawn in, for a suite to read. */
  colourOfBody(key: BodyKey): string | null {
    if (!this.meshes.has(key) || !this.isBody(key) || this.ghosts.get(key) === 'faint') return null;
    return this.drawnColours.get(key) ?? null;
  }

  /** A solid or a sheet: part of the model, shaded, and offering faces and edges. */
  private isBody(key: BodyKey): boolean {
    const kind = this.kinds.get(key);
    return kind === 'solid' || kind === 'sheet';
  }

  /** One render group per B-rep face, so a single face can carry its own material. */
  private applyMaterials(key: BodyKey): void {
    const mesh = this.meshes.get(key);
    if (mesh === undefined) return;

    const faces = this.faces.get(key) ?? [];
    const base = this.baseMaterial(key);
    const mode = this.ghosts.get(key);
    const made = this.featureFaces.get(key) ?? [];

    // Only what this node added, and nothing of what it was added to.
    if (mode === 'faces') {
      mesh.geometry.clearGroups();
      for (const index of made) {
        const face = faces[index];
        if (face !== undefined) {
          mesh.geometry.addGroup(face.triangleStart * 3, face.triangleCount * 3, 0);
        }
      }
      mesh.material = [this.ghostFaceMaterial];
      return;
    }

    mesh.geometry.clearGroups();
    mesh.material = base;
    this.applyTint(key, mesh, mode === undefined && this.isBody(key));
  }

  /** Lays the body's highlights over it: the whole body, its picked face, its own faces. */
  private applyTint(key: BodyKey, mesh: THREE.Mesh, highlightable: boolean): void {
    let overlay = this.tints.get(key);
    const faces = this.faces.get(key) ?? [];
    const hot =
      this.highlightedFace !== null && this.highlightedFace.body === key
        ? (this.highlightedFace.faceIndex ?? -1)
        : -1;
    const lit =
      this.litFaces === nodeOfBody(key) ? new Set(this.featureFaces.get(key) ?? []) : null;
    const picked = this.isPicked(key);
    const whole = this.isHighlighted(key);
    const anything =
      highlightable && (picked || whole || hot >= 0 || (lit !== null && lit.size > 0));

    if (!anything) {
      if (overlay !== undefined) overlay.visible = false;
      return;
    }
    if (overlay === undefined) {
      overlay = new THREE.Mesh(new THREE.BufferGeometry(), [
        this.bodyTint,
        this.faceTint,
        this.litTint,
        this.pickTint,
      ]);
      // After the sketches, before the edges.
      overlay.renderOrder = 1;
      this.tints.set(key, overlay);
      this.scene.add(overlay);
    }
    // The body's own buffers, so a new mesh for the body is followed here and
    // nothing is uploaded twice.
    const geometry = overlay.geometry;
    const source = mesh.geometry;
    if (geometry.getAttribute('position') !== source.getAttribute('position')) {
      geometry.setAttribute('position', source.getAttribute('position'));
      geometry.setAttribute('normal', source.getAttribute('normal'));
      geometry.setIndex(source.getIndex());
      geometry.boundingSphere = source.boundingSphere;
    }
    geometry.clearGroups();
    if (faces.length === 0) {
      if (picked || whole) geometry.addGroup(0, Infinity, picked ? 3 : 0);
    } else {
      for (let index = 0; index < faces.length; index++) {
        const face = faces[index]!;
        const slot =
          index === hot ? 1 : (lit?.has(index) ?? false) ? 2 : picked ? 3 : whole ? 0 : -1;
        if (slot >= 0) geometry.addGroup(face.triangleStart * 3, face.triangleCount * 3, slot);
      }
    }
    overlay.visible = mesh.visible;
  }

  /**
   * Picks out the faces a node made, on a body that is drawn as usual.
   *
   * When the node's result is still the model — a fillet nothing has been built
   * on since — there is nothing to ghost. What it is responsible for is still
   * worth pointing at, so those faces take the ghost's colour in place.
   */
  setLitFaces(nodeId: NodeId | null): void {
    if (this.litFaces === nodeId) return;
    const touched = [this.litFaces, nodeId];
    this.litFaces = nodeId;
    for (const key of this.meshes.keys()) {
      if (touched.includes(nodeOfBody(key))) this.applyMaterials(key);
    }
  }

  /** Whether this body's node reported faces of its own making on it. */
  hasFeatureFaces(body: BodyKey): boolean {
    return (this.featureFaces.get(body) ?? []).length > 0;
  }

  setHighlight(target: Highlight | null): void {
    const same =
      this.highlighted?.node === target?.node && this.highlighted?.port === target?.port;
    if (same) return;
    this.highlighted = target === null ? null : { ...target };
    for (const key of this.meshes.keys()) this.applyMaterials(key);
  }

  setFaceHighlight(hit: FaceHit | null): void {
    const same =
      this.highlightedFace?.body === hit?.body &&
      this.highlightedFace?.faceIndex === hit?.faceIndex;
    if (same) return;

    const previous = this.highlightedFace;
    this.highlightedFace = hit !== null && hit.faceIndex !== null ? hit : null;
    if (previous !== null) this.applyMaterials(previous.body);
    if (this.highlightedFace !== null) this.applyMaterials(this.highlightedFace.body);
  }

  facesOf(key: BodyKey): readonly FaceInfo[] | undefined {
    return this.faces.get(key);
  }

  /** Visible bodies, solid or sheet, leaving out sketches, which do not belong in an export. */
  modelBodies(): BodyKey[] {
    return [...this.kinds.keys()].filter((key) => this.isBody(key));
  }

  setMesh(payload: MeshPayload): void {
    this.kinds.set(payload.body, payload.kind);
    this.faces.set(payload.body, payload.faces);
    this.featureFaces.set(payload.body, payload.featureFaces);
    this.faceIds.set(payload.body, payload.faceIds);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(payload.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(payload.normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(payload.indices, 1));
    geometry.computeBoundingSphere();

    const existing = this.meshes.get(payload.body);
    if (existing !== undefined) {
      existing.geometry.dispose();
      existing.geometry = geometry;
    } else {
      const mesh = new THREE.Mesh(geometry, this.solidMaterialIn(DEFAULT_COLOUR));
      mesh.userData.body = payload.body;
      mesh.visible = this.ghosts.get(payload.body) !== 'edges';
      mesh.renderOrder = payload.kind === 'sketch' ? 1 : 0;
      mesh.renderOrder = payload.kind === 'sketch' ? 1 : 0;
      this.meshes.set(payload.body, mesh);
      this.scene.add(mesh);
    }

    this.applyMaterials(payload.body);
    this.setEdgeGeometry(payload);
    this.sizeDatums();
  }

  /** Edges are their own object: line picking and surface picking do not mix. */
  private setEdgeGeometry(payload: MeshPayload): void {
    this.edges.set(payload.body, payload.edges);

    const existing = this.edgeLines.get(payload.body);
    if (payload.edges.length === 0) {
      if (existing !== undefined) {
        this.scene.remove(existing);
        existing.geometry.dispose();
        this.edgeLines.delete(payload.body);
      }
      return;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(payload.edgePositions, 3));
    geometry.computeBoundingSphere();

    if (existing !== undefined) {
      existing.geometry.dispose();
      existing.geometry = geometry;
    } else {
      const lines = new THREE.LineSegments(geometry, this.edgeMaterial);
      lines.userData.body = payload.body;
      lines.renderOrder = 2;
      this.edgeLines.set(payload.body, lines);
      this.scene.add(lines);
    }

    this.applyEdgeMaterials(payload.body);
  }

  /** One render group per B-rep edge, mirroring how faces carry their own material. */
  private applyEdgeMaterials(key: BodyKey): void {
    const lines = this.edgeLines.get(key);
    if (lines === undefined) return;

    const edges = this.edges.get(key) ?? [];
    const chosen = this.chosenEdges.get(key);
    const hot = this.hoveredEdge?.body === key ? this.hoveredEdge.edgeIndex : -1;

    // A ghost's outline is the ghost's colour, so which is which is never in
    // doubt when one stands exactly where the other does.
    const ghost = this.ghosts.get(key);
    const hidden =
      !this.showEdges &&
      !this.edgePicking &&
      ghost === undefined &&
      this.isBody(key);
    const base =
      this.hoveredSketch === key
        ? this.edgeHoverMaterial
        : ghost === 'faint'
          ? this.ghostEdgeMaterial
          : hidden
            ? this.hiddenEdgeMaterial
            : this.edgeMaterial;

    lines.geometry.clearGroups();
    if (edges.length === 0 || (hot < 0 && (chosen === undefined || chosen.size === 0))) {
      lines.material = base;
      return;
    }

    for (const [index, edge] of edges.entries()) {
      const slot = index === hot ? 1 : (chosen?.has(index) ?? false) ? 2 : 0;
      lines.geometry.addGroup(edge.segmentStart * 2, edge.segmentCount * 2, slot);
    }
    lines.material = [base, this.edgeHoverMaterial, this.edgeChosenMaterial];
  }

  retain(visible: readonly BodyKey[]): void {
    const keep = new Set(visible);
    for (const [key, mesh] of this.meshes) {
      if (keep.has(key)) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      this.meshes.delete(key);
      this.drawnColours.delete(key);
      this.kinds.delete(key);
      this.faces.delete(key);
      this.featureFaces.delete(key);
      this.faceIds.delete(key);
      const lines = this.edgeLines.get(key);
      if (lines !== undefined) {
        this.scene.remove(lines);
        lines.geometry.dispose();
        this.edgeLines.delete(key);
      }
      const tinted = this.tints.get(key);
      if (tinted !== undefined) {
        this.scene.remove(tinted);
        this.tints.delete(key);
      }
      this.edges.delete(key);
      this.chosenEdges.delete(key);
      if (this.highlightedFace?.body === key) this.highlightedFace = null;
      if (this.hoveredEdge?.body === key) this.hoveredEdge = null;
      if (this.hoveredSketch === key) this.hoveredSketch = null;
    }

    this.sizeDatums();
  }

  frameOnce(): void {
    // Not while a sketch holds the camera: the first mesh a new sketch produces
    // would otherwise swing the view off the plane being drawn on.
    if (this.savedView !== null) return;
    if (this.framed || this.meshes.size === 0) return;
    if (this.frameModel(ISOMETRIC)) this.framed = true;
  }

  /**
   * Brings everything into view without turning it: the camera keeps the
   * direction it looks from. While sketching that is the plane's normal, so the
   * sketch stays square to the screen.
   */
  fitView(): void {
    this.frameModel(null);
  }

  /**
   * The isometric view, framed. Not while sketching: the view there belongs to
   * the plane, and turning it would leave the drawing at an angle.
   */
  isometricView(): void {
    if (this.savedView !== null) return;
    this.camera.up.set(0, 0, 1);
    this.frameModel(ISOMETRIC);
  }

  /**
   * Framed from a chosen direction, with a chosen up. For a picture taken
   * without a person at the controls: a top view needs an up other than the
   * world's, which it looks straight along.
   */
  viewFrom(direction: { x: number; y: number; z: number }, up: { x: number; y: number; z: number }): boolean {
    if (this.savedView !== null) return false;
    this.camera.up.set(up.x, up.y, up.z).normalize();
    return this.frameModel(new THREE.Vector3(direction.x, direction.y, direction.z).normalize());
  }

  /**
   * Framed on a cube of `size` millimetres about `center`, rather than on the
   * whole model, from a chosen direction: a detail too small to make out when
   * the whole part fills the picture. The cube is fitted as it projects, so a
   * square view shows exactly its side and an oblique one its silhouette.
   * `pictureAspect` is the width over height of a snapshot to be taken.
   */
  viewBox(
    center: { x: number; y: number; z: number },
    size: number,
    direction: { x: number; y: number; z: number },
    up: { x: number; y: number; z: number },
    pictureAspect = Number.POSITIVE_INFINITY,
  ): boolean {
    if (this.savedView !== null || !(size > 0)) return false;
    const model = new THREE.Box3();
    for (const mesh of this.meshes.values()) model.expandByObject(mesh);
    if (model.isEmpty()) return false;

    const middle = new THREE.Vector3(center.x, center.y, center.z);
    const from = new THREE.Vector3(direction.x, direction.y, direction.z).normalize();
    this.camera.up.set(up.x, up.y, up.z).normalize();
    // Back beyond the whole model, not only the cube, so the near plane slices
    // nothing in front of the detail; the model is what is drawn, not the cube.
    const reach = model.distanceToPoint(middle) + Math.max(model.getSize(new THREE.Vector3()).length(), size, 1);
    this.controls.target.copy(middle);
    this.camera.position.copy(middle).addScaledVector(from, Math.max(reach * 4, 500));
    this.camera.zoom = 1;
    this.camera.lookAt(middle);
    this.camera.updateMatrixWorld();

    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const screenUp = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    let wide = 0;
    let tall = 0;
    for (const corner of [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => [x, y, z])))) {
      const offset = new THREE.Vector3(corner[0]!, corner[1]!, corner[2]!).multiplyScalar(size / 2);
      wide = Math.max(wide, Math.abs(offset.dot(right)) * 2);
      tall = Math.max(tall, Math.abs(offset.dot(screenUp)) * 2);
    }
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    // A snapshot crops the view to the picture's shape; fitted to the wider
    // of the two, a cube seen across a face diagonal lost its sides.
    const aspect = Math.min(width === 0 || height === 0 ? 1 : width / height, pictureAspect);
    // A little room, so the cube's own edges are not on the picture's.
    this.viewHeight = this.uncovered(Math.max(tall, wide / aspect) * 1.05);
    this.applyFrustum();
    this.controls.update();
    this.cameraChanged();
    return true;
  }

  /**
   * Cuts everything drawn by a plane and keeps the side `normal` points to,
   * the solids capped with hatching where they are cut; null draws them whole.
   * For a picture of the inside: picking still sees the whole model.
   */
  setSection(plane: { normal: { x: number; y: number; z: number }; constant: number } | null): void {
    if (plane === null) {
      this.section = null;
      this.renderer.clippingPlanes = [];
    } else {
      const normal = new THREE.Vector3(plane.normal.x, plane.normal.y, plane.normal.z);
      const length = normal.length();
      if (!(length > 0)) throw new Error('a section plane needs a direction');
      this.section = new THREE.Plane(normal.divideScalar(length), plane.constant / length);
      this.renderer.clippingPlanes = [this.section];
    }
    // The occlusion was worked out from the bodies uncut.
    this.occlusion.invalidate();
  }

  /**
   * Where six-axis motion comes from. Asked every frame, so the source only has
   * to say what the controller is doing now; `null` stops asking.
   */
  setMotionSource(source: (() => Motion) | null): void {
    this.motionSource = source;
    this.motion = STILL;
  }

  /**
   * Moves the view the way a six-axis controller's cap is being pushed.
   *
   * The model follows the cap — push it right and the model goes right — so
   * the camera moves the opposite way. Rotation is a turntable about the
   * world's up and the screen's horizontal, as the mouse orbits, so the two
   * never disagree about which way is up; the cap's roll is left unused for
   * that reason.
   */
  private applyMotion(motion: Motion, seconds: number): void {
    if (isStill(motion) || seconds <= 0) return;
    // A tab that stalled — a long solve, a breakpoint — must not leap the view
    // by everything the cap asked for in the meantime.
    const dt = Math.min(seconds, 0.1);
    const camera = this.camera;
    const target = this.controls.target;

    camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize();

    // In millimetres: what is on screen now, so a pan crosses the same share of
    // the view however far in it is zoomed.
    const visible = this.viewHeight / camera.zoom;
    const step = visible * MOTION_PAN_RATE * dt;
    const pan = new THREE.Vector3()
      .addScaledVector(right, -motion.pan.x * step)
      .addScaledVector(up, -motion.pan.z * step);
    camera.position.add(pan);
    target.add(pan);

    let zoomed = false;
    if (motion.pan.y !== 0) {
      // Pushing away sends the model away. An orthographic camera shows the
      // same thing from any distance, so that is a zoom, not a dolly.
      const factor = Math.exp(-motion.pan.y * MOTION_ZOOM_RATE * dt);
      camera.zoom = Math.min(Math.max(camera.zoom * factor, 1e-3), 1e4);
      camera.updateProjectionMatrix();
      zoomed = true;
    }

    // Sketching locks the view square to the plane; the controller obeys the
    // same lock the mouse does, or one push would turn the drawing askew.
    if (this.controls.enableRotate && (motion.rotate.x !== 0 || motion.rotate.z !== 0)) {
      const offset = camera.position.clone().sub(target);
      const worldUp = camera.up.clone().normalize();

      // The model turns with the twist, so the camera goes round the other way.
      offset.applyAxisAngle(worldUp, -motion.rotate.z * MOTION_ROTATE_RATE * dt);

      // Tipping the camera about the screen's horizontal changes its angle from
      // straight up by exactly the tip. Held short of the poles: past one,
      // "up" points the wrong way and the view flips over in a single frame.
      const tip = -motion.rotate.x * MOTION_ROTATE_RATE * dt;
      const polar = offset.angleTo(worldUp);
      const allowed =
        Math.min(Math.max(polar + tip, MOTION_POLE_MARGIN), Math.PI - MOTION_POLE_MARGIN) - polar;
      const horizontal = new THREE.Vector3().crossVectors(worldUp, offset).normalize();
      // Turning about this axis by a positive angle carries the offset from
      // `up` towards the horizon, which is what increases the polar angle.
      if (horizontal.lengthSq() > 0) offset.applyAxisAngle(horizontal, allowed);

      camera.position.copy(target).add(offset);
    }

    this.controls.update();
    // A zoom alone leaves the camera where it was, which the controls do not
    // count as a change, and anything drawn to a size in pixels has to hear it.
    if (zoomed) this.cameraChanged();
  }

  /**
   * Frames every body, and the sketch being drawn, from a direction: the one
   * given, or the one the camera is already looking from.
   */
  private frameModel(direction: THREE.Vector3 | null): boolean {
    const box = new THREE.Box3();
    for (const mesh of this.meshes.values()) box.expandByObject(mesh);
    if (this.sketchLine !== null) box.expandByObject(this.sketchLine);
    if (this.sketchPoints !== null) box.expandByObject(this.sketchPoints);
    if (box.isEmpty()) return false;

    const center = box.getCenter(new THREE.Vector3());
    const span = Math.max(box.getSize(new THREE.Vector3()).length(), 1);
    const from =
      direction?.clone() ?? this.camera.position.clone().sub(this.controls.target).normalize();

    this.controls.target.copy(center);
    // How far back the camera stands makes no difference to what it sees here,
    // only to what is in front of it, so it stands well back.
    this.camera.position.copy(center).add(from.multiplyScalar(Math.max(span * 4, 500)));
    this.camera.zoom = 1;
    // Room around it, in the part of the viewport the toolbar leaves showing.
    this.viewHeight = this.uncovered(this.heightFor(span * 1.5));
    this.applyFrustum();
    this.controls.update();
    this.cameraChanged();
    return true;
  }

  /**
   * Fits the frustum to the viewport. The height is what framing decided and
   * the width follows the shape of the container, so a wider window shows more
   * of the model rather than the same model stretched.
   */
  private applyFrustum(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;

    const half = this.viewHeight / 2;
    const aspect = width / height;
    // Lifting the frustum by half the covered strip puts the point the camera
    // looks at in the middle of what is left uncovered, rather than behind the
    // toolbar's lower edge. Panning, zooming and picking all go through the
    // same projection, so nothing else has to know.
    const lift = (Math.min(this.topInset, height * 0.5) / 2) * (this.viewHeight / height);
    this.camera.left = -half * aspect;
    this.camera.right = half * aspect;
    this.camera.top = half + lift;
    this.camera.bottom = -half + lift;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Tells the view how much of its top the toolbar covers. Called whenever the
   * toolbar changes height, which a tab with fewer tools or a narrow window can
   * make it do.
   */
  setTopInset(pixels: number): void {
    if (!Number.isFinite(pixels) || Math.abs(pixels - this.topInset) < 0.5) return;
    this.topInset = Math.max(pixels, 0);
    this.applyFrustum();
    this.cameraChanged();
  }

  /** A height big enough that `height` of it fits below the toolbar. */
  private uncovered(height: number): number {
    const glass = this.container.clientHeight;
    if (glass === 0) return height;
    const showing = Math.max(glass - Math.min(this.topInset, glass * 0.5), 1);
    return height * (glass / showing);
  }

  /**
   * The height needed to show something of this size, whatever shape the
   * viewport is. A tall narrow window has to pull back further, or the model
   * runs off the sides.
   */
  private heightFor(span: number): number {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    const aspect = width === 0 || height === 0 ? 1 : width / height;
    return aspect >= 1 ? span : span / aspect;
  }

  private resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width === 0 || height === 0) return;
    // The style is updated along with the drawing buffer. Left out, the canvas
    // element takes its layout size from the buffer, which on a display with
    // two device pixels to the pixel is twice the container: the view is drawn
    // at double size with its right and bottom halves clipped away, and every
    // conversion between the screen and the model is out by the same factor.
    this.renderer.setSize(width, height);
    const ratio = this.renderer.getPixelRatio();
    this.occlusion.setSize(width * ratio, height * ratio);
    this.applyFrustum();
    this.cameraChanged();
  }
}

/** A background darker at the bottom, so the model sits in front of something. */
function verticalGradient(top: number, bottom: number): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context !== null) {
    const gradient = context.createLinearGradient(0, 0, 0, canvas.height);
    gradient.addColorStop(0, `#${top.toString(16).padStart(6, '0')}`);
    gradient.addColorStop(1, `#${bottom.toString(16).padStart(6, '0')}`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** An unlit, see-through colour for laying a highlight over a body. */
/**
 * A standard material shaded one colour from the front and another from the
 * back. Three has no back colour of its own, so the fragment shader is told
 * which side it is drawing and swaps the colour there.
 */
function sheetMaterial(front: number, back: number): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    color: front,
    metalness: 0.0,
    roughness: 0.45,
    side: THREE.DoubleSide,
  });
  const backColour = new THREE.Color(back);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.backDiffuse = { value: backColour };
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform vec3 backDiffuse;\nvoid main() {')
      .replace(
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        'vec4 diffuseColor = vec4( gl_FrontFacing ? diffuse : backDiffuse, opacity );',
      );
  };
  // One program for every sheet, rather than one per compile.
  material.customProgramCacheKey = () => 'sheet-two-sided';
  return material;
}

/** Dimmed while a sketch is drawn, so the sketch can be seen through the bodies. */
/** Diagonal stripes in screen space, flat and unlit: the conventional mark of a cut. */
function hatchMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ color: 0xf1f3f8, side: THREE.BackSide });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      `#include <dithering_fragment>
      if (fract((gl_FragCoord.x + gl_FragCoord.y) / 9.0) < 0.38) gl_FragColor.rgb = vec3(0.13, 0.16, 0.32);`,
    );
  };
  return material;
}

function dimMaterial(material: THREE.MeshStandardMaterial, dimmed: boolean): void {
  material.transparent = dimmed;
  material.opacity = dimmed ? 0.25 : 1;
  material.needsUpdate = true;
}

function tint(colour: number, opacity: number): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: colour,
    // A sheet is selected from either side; on a solid the back faces lie
    // behind its own front ones and are depth-tested away.
    side: THREE.DoubleSide,
    transparent: true,
    opacity,
    depthWrite: false,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
}
