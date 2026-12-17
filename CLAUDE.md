# Working on wireCAD

Things you would otherwise learn the hard way. This is a briefing, not a
journal: keep it short, edit it in place, and let `git log` be the history.
Design reasoning for work spanning several changes goes in `docs/`; the
architecture is in `README.md`.

## Prove it before you say it

- `npm test` — the unit suite, about two seconds. `npm run test:kernel` — the
  kernel suite, about six, most of it Shell. `npm run test:all` runs both, and
  is what the deploy runs. `npm run typecheck` — no emit, strict.
- A test named `*.kernel.test.ts` runs on the real kernel. `kernelModel()`
  (`src/testing/model.ts`) gives a document to build with every node the worker
  has, and reads back exact volumes, extents, areas and edges; a read
  re-evaluates if the document changed. The kernel loads once per run, in one
  worker shared by every such file; a test that leaves state on `oc` leaves it
  for the next file.
- The browser suites need a dev server already running and Chromium's path:

  ```
  npm run dev &
  CHROMIUM_PATH=/opt/pw-browsers/chromium npm run verify:browser
  ```

  There are thirty-five, one `verify:<name>` script each: `browser edges
  profile links constraints preview ghost drag glyphs datums menu move edit
  rollback viewport-menu references operation offset spacemouse trace groups
  split surface picking popout appearance thicken
  stitch mirror combine pattern lists library revolve expressions`. They take several minutes together. A geometric fact that needs no
  interface belongs in a kernel test instead; the browser suites keep what
  only a browser can show — dialogs, clicks, previews — and the volumes that
  prove a dialog wired the graph as it should.
- Anything about the interface is claimed only after looking at a screenshot.
  Assertions pass on things that look wrong.
- A screenshot read at reduced size turns a one-pixel coloured line white. Read
  the pixels before deciding a highlight is missing.
- When a test click misses, suspect the test before the code. Several "bugs"
  here were clicks landing on the toolbar or the sketch panel. Check with
  `document.elementFromPoint` and fail loudly rather than silently missing.
- The toolbar floats over the top of the viewport, and the node editor takes the
  bottom half. Useful canvas is smaller than the canvas. The camera centres what
  it frames below the toolbar (`Viewport.setTopInset`, fed the toolbar's
  measured height), so anything that resizes the toolbar is handled; a probe
  that ray-casts the canvas still has to ask `elementFromPoint` whether a click
  there would reach it. Each tab's toolbar has its own height, so find a
  point after changing tab, not before. The Solid tab is full at 1280 px:
  `Toolbar.fit` draws it compact, then with two-word labels stacked, before
  it lets it wrap — a new tile there costs a second row unless room is made.
- The origin squares take a click before the body behind them, and are
  sized from the scene, so they move when a preview changes it. A face lying
  in an origin plane ties with its square. Aim off the origin planes, and ask
  `viewport.datumAt` as well as `faceAt`.

## Designing for the owner

Asked to design a part rather than change wireCAD, read `docs/agent.md`:
build with `npm run -s wirecad`, check every step's numbers and look at its
picture (`look`), publish to the owner's library, and they watch it in
wireCAD. `npm run verify:wirecad` checks the command itself; it needs
Chromium for `look`, but no dev server.

## What the owner has to test

Each merged change the owner can see gets a GitHub issue labelled `to-test`:
*To test: <what> (pull request N)*, a checklist the owner ticks on GitHub, and
comments for what goes wrong. Opening it is part of finishing a change, after
the merge, with the footer GitHub comments need. When the owner asks what to
test, or to look at their reports, read the open `to-test` issues: ticks with
`gh api repos/leftoverjacksons/wireCAD/issues?labels=to-test`, reports from
each issue's comments. A fix for a report names its issue in the pull request
(`Fixes #N` only when it settles the whole issue). `docs/to-test.md` keeps
only what the owner has confirmed.

## The kernel lies quietly

`opencascade.js` is compiled with C++ exception catching turned **off**.

- A failed operation does not throw. It returns something wrong. Check the
  result; never infer success from the absence of an error.
- Listed in `Supported APIs.md` does not mean bound, or bound the way you would
  guess. Probe it in the browser before building on it.
- `First()` is `First_1()`, and the reference it hands back is freed by
  `RemoveFirst()`. Take a `Reversed()` copy to keep a shape past that.
- `TopTools_ListIteratorOfListOfShape` is unbound — empty the list instead.
- `TopExp_Explorer` visits a shared edge once per face it bounds: a cube
  gives 24 edges and 48 vertices. Take each once (`IsSame`) before counting.
- `BRepClass_FaceClassifier_4` projects the point onto the face's surface
  first, so a point above a face reads as inside it. Check the point is on
  the face (`BRepExtrema_DistShapeShape_2`) before asking.
- What each operation reports about where faces went, the ground naming
  stands on, is pinned in `src/geometry/history.kernel.test.ts`.
- `compoundOf` hands a single shape back as itself, not wrapped. Free what
  went into a compound only when there was more than one (`gathered` does).
- `BRepGProp.VolumeProperties_1` and `SurfaceProperties_1` sample a fixed
  number of points an edge, not a span: a spline of several spans on one edge
  measures up to 1% out, and the error-controlled `_2` forms are no better for
  volume. Measure such a body with `meshVolume` (`src/testing/model.ts`).
- A spline edge is a B-spline whose inner knots are double, not triple: triple
  knots read as corners, and Shell then refuses the body.
- Thickening is not bound usably: `BRepOffset_MakeOffset` is missing,
  `PerformByJoin` has no thickening flag, and the simple-offset classes build
  wrong solids. `src/geometry/thicken.ts` assembles one instead.
- `BRepBuilderAPI_Sewing` changes the shapes it is given (edge tolerances
  raised in place), and sews a shape carrying a location into loose faces.
  Give it copies with the placement built in (`ownCopy` in `thicken.ts`).
  Its `Perform` takes a `Handle_Message_ProgressIndicator_1()`; there is no
  `Message_ProgressRange` in this build.
- A whole-turn revolve reports no face generated from a profile edge square
  to its axis; a part turn does. `faceThrough` in `naming.ts` finds it.
- `BRepPrimAPI_MakeBox_2` takes four arguments, not the obvious two;
  `MakeBox_3` takes two corner points. `Build()` takes no progress argument.
- The glue loads under Node only as CommonJS: its closing `export default`
  turned into `module.exports`, `require`d, and handed the `.wasm` file's
  bytes as `wasmBinary` (left to `fetch` them, it fails). The kernel suite's
  global setup writes that copy to `node_modules/.cache/wirecad/` each run, so
  probing a binding is a kernel test away; nothing patched is committed.

- `verify:library` talks to a fake GitHub (`src/testing/fake-github.ts`)
  through Playwright's routing; the library's unit tests use the same fake.
  Nothing in the suites reaches `api.github.com`.

- Do not switch branches or reset the checkout while a browser suite runs:
  the dev server serves `src/` live, a rewritten file reloads the page, and
  the suite fails on a missing `window.__…` helper for no reason of its own.

## Invariants worth not breaking

- **Wire orientation.** An outer loop runs anticlockwise and a hole runs
  clockwise. Get it wrong and OCCT builds a face that is silently wrong — the
  bug that cost the most here was a 7% volume error with nothing reported.
- **Component dimensions are signed.** `horizontalDistance` and
  `verticalDistance` measure `b - a`, so order the ends to make the number
  positive; reversed, applying it turns the geometry back to front.
- **A drawing asserts only what it shows.** An edge drawn flat is horizontal;
  its length is never assumed. A fresh sketch is honestly under-constrained.
- **A body is a node's output port, not the node.** A split makes two from one
  node. The viewport, hits, ghosts, chosen edges and meshes are keyed by
  `BodyKey` (`node/port`); what is about the node — the eye, roll-back, the
  ghost of what it made — stays per node. A test probing a viewport map with a
  bare node id finds nothing and fails for the wrong reason.
- **A port's `keeps` is fixed, so a node whose answer depends on a choice
  grows the port.** Mirror keeps its body for *New body* and replaces it for
  *Join*; its `body` port comes from `expand`, worked out from `operation`.
  Everything that asks about `keeps` goes through `graph.schemaOf`, which is
  what makes that work; reading the registry's schema would not.
- **A body is a solid or a sheet**, and the wire carries both as `geometry`;
  the shape says which (`src/geometry/forms.ts`). A feature that only works on
  solids must call `requireSolid` first: given a sheet, the kernel answers
  wrong without a word. An input that reads a body to make a new one says
  `keeps`, or the body it read is taken off screen as if replaced.
- **A colour belongs to a body, not to a feature.** It is kept on the node the
  body was born at (`GraphNode.appearance`), found by the walk back that finds
  its name, and never reaches the evaluator's hash. The viewport shares one
  material per colour and swaps it on a recolour: the path tracer notices a
  changed material, not a colour changed in place.
- **A sketch entity's id is permanent; its index is not.** Faces will be
  named after the entity they were swept from (`docs/naming.md`), so an id is
  never reused. Add entities only through `addEntity` and remove them only
  through `keepEntities` (`src/sketch/model.ts`); one pushed straight onto the
  list has no id, and saving the sketch throws.
- **Points the body placed are not unknowns.** A sketch's reference points keep
  their slots in the solver's vector but have no Jacobian column. Anything that
  counts freedom, drags, or deletes points has to ask `fixedPoints` first.
- **Topological naming.** Faces are found by normal and rank, edges by
  bounding-box fraction, direction and length. Translation preserves both, which
  is why Move is safe mid-chain; rotation would not be. Bodies now also carry
  face names by origin (`docs/naming.md`, `src/geometry/naming.ts`). Fillet
  and Chamfer find a named edge by name (`{a|b}`, then the numbers as a
  hint); faces are still found by place. A stored edge list may hold
  strings, so count edges with `edgeRefCount`, never `length / 7`. A node
  that names faces sets `names: true` and builds its id into them; such a
  node is no longer shared with an identical one.
- **A frame is two passes.** Opaque solid bodies are drawn first, tone-mapped
  and darkened by ambient occlusion (`src/occlusion.ts`); everything else is
  drawn over them untoned, depth-tested against them. A new opaque thing that
  should look like part of the model has to be classed as a body in
  `Viewport.draw`, or it gets neither. Occlusion is reused while the camera
  and bodies are still; anything else that changes what it would show must
  call `invalidate()`. Path tracing (`src/path-tracing.ts`), when on, goes
  between the two: over the rasterised bodies, which still supply the depth,
  and under the overlays. While it runs, the camera is still on the bodies'
  own layer: anything it renders from another scene must enable the layers
  it needs, or it silently draws nothing. A solid body always keeps its own
  material: its highlights (selected, picked face, a node's own faces) are
  tints in the overlay pass (`Viewport.applyTint`). A highlight swapped in as
  a material restarts tracing and lights the faces beside it in its colour.
- **Path tracing is off where WebGL is emulated**, which is everywhere the
  suites run, so only `verify:trace` exercises it. Its shader takes a minute
  or more to compile in SwiftShader and blocks the page while it does.
- **WebGPU does not work here.** Chromium offers an adapter with
  `--enable-unsafe-webgpu`, then drops the instance: nothing it draws can be
  seen or read back, and the GPU process takes the WebGL context down with
  it. A WebGPU path tracer was tried (pull request 23) and removed: on the
  owner's GPU it looked worse and converged slower than the WebGL one.
- **three-gpu-pathtracer's WebGL helpers predate three 0.187's PMREM** and
  throw on the missing `cube_uv_reflection_fragment` chunk. The traced
  studio is made by `src/traced-studio.ts` instead; do not reach for them.
- **A plane the design makes is drawn across the bodies**, so it is in front
  of part of every body it crosses. It takes a click over a body only while a
  dialog asks for a plane (`Viewport.setPlanePicking`); a probe aiming at one
  should ask `designPlaneScreenPoint` where it can be clicked. Its material
  is polygon-offset away from the camera: a plane lying in a face otherwise
  ties with it in depth and tints some of its triangles, not others.
- **Pixels are converted at draw time.** Arrowheads, relation marks and an
  unplaced dimension's standoff are given in pixels and turned into millimetres
  using what a pixel is currently worth. Anything that changes that — a zoom —
  has to redraw them, or they silently become model-sized.
- **A group is presentation, and must stay convex.** Groups live on the
  `Graph` beside the nodes, nest by `parent`, and never reach the evaluator's
  hash. Every group drawn — a box, or an open frame — is one unit to the
  layout, so no wire may leave it and come back in; that would be a cycle.
  `planGroup` refuses such a set; `groupDisplay` lets a group made non-convex
  later go `loose`. The layout and the editor must both take a group's state
  from `groupDisplay`, or they disagree about where things are.
- **The node editor may be in another window.** *Pop out* moves its element
  into a floating Document Picture-in-Picture window where the browser has
  one, and *Window* into a `window.open` popup (`src/ui/editor-window.ts`).
  `verify:popout` runs both, and the fallback with `NO_FLOAT=1`. Inside the editor and
  its menus, ask `container.ownerDocument` and its `defaultView`, never the
  global `document` or `window`, and do not test its nodes or events with
  `instanceof`: the popup is another realm. A page-wide shortcut or a clock the
  editor depends on must be lent to the popup in `onOpen`.
- **An avatar's link is a real edge, not drawn.** A `math.avatar` reads its
  Number through an ordinary edge (`src/core/avatars.ts`), so evaluation,
  groups and the layout see it like any other; only the editor hides it and
  takes away the port that would pull it off. A probe counting drawn wires
  will not see it, and one counting edges will.
- **In the node editor the left button selects and the middle one pans.** A
  test that drags the background expects a marquee, not a pan.
- **The camera's matrices are stale until something draws.** Call
  `updateMatrixWorld()` before projecting or raycasting, or you measure against
  the view before last.

## Hardware nobody here has

- The SpaceMouse is read through WebHID and no device is attached where the
  suites run. `verify:spacemouse` feeds reports to the real handler through a
  stand-in device; the raw axis signs come from the protocol as publicly
  described, not from a device. A report from someone holding one outranks the
  test.
- Measured once (SpaceMouse Compact, Windows, Edge, 3DxWare installed, via
  *Record input*): two 6-byte reports, ids 1 and 2, sent as a pair every 16 ms;
  peaks near ±300. Cross-talk is large — a push forward reports tip, roll and
  twist of 150–300 alongside it. 3DxWare also sends wheel events of ±100 about
  every 100 ms while the cap moves; `driver-scroll.ts` drops them.
- When the device misbehaves, ask for a *Record input* file before guessing.
  Three guesses went into the zoom stutter; the recording would have named the
  driver's wheel events in one.

## Style

- Comments say **why**, never what. Test names are sentences about behaviour.
- Commit messages are written to be read: what changed, why, and the bugs found
  on the way, including ones older than the change.
- Report what happened. A failing test is reported with its output; a skipped
  step is named as skipped.

## Working with the branch

- Branch from `main`, merge promptly, delete the branch after.
- **Finish a change by opening a pull request and merging it**, without waiting
  to be asked. The owner evaluates on the hosted site, which only builds from
  `main`, so a change that is not merged cannot be looked at; the pull request
  is what there is to revert if it turns out wrong. Verify first, then merge.
- Do not run two sessions against the same files at once. Two edits to
  `src/viewport.ts` on different branches is how a quiet afternoon ends.
- If the branch falls behind, merge `main` in and re-run the suites.
