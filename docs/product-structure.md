# Product structure

Notes on a piece of work that spans many changes: splitting bodies, gathering
bodies into components, placing components as instances, joining instances so
they move, swapping one variant for another, and reaching into a saved design to
reuse part of it. Like `editing-the-chain.md`, they are one undertaking because
they all rest on the same few distinctions, and getting those wrong early would
be expensive to undo later.

Nothing here is built yet. The status of each piece is at the bottom. Everything
above it is reasoning, written down before any code so that the code can be held
to it.

The aim, as the owner put it: draw parts fluidly, sort them into good functional
hierarchies, assemble them relative to one another, and keep variants of a part
that can be swapped in and out.

## Three things, not two

The questions here ("why is a body not a component?") come from blending three
distinct things:

| | What it is | Stable identity? |
|---|---|---|
| **Body** | Geometry: one solid, the result of operations | No. It is split, merged, consumed |
| **Component** | A definition: a claim that some bodies are *one part* | Yes. Named, counted, swapped |
| **Instance** | A use of a definition: the definition plus a placement in a parent | Yes, separately from the definition |

A body is a fact about geometry. A component is a decision about function. The
two do not line up one-to-one:

- One part can be several bodies: a gasket moulded onto a shell, or a
  print-in-place hinge. They move together and are made together. **Multi-body
  components are wanted.**
- Some bodies are never parts. A tool that exists only to cut, or a keep-out
  volume, is in a component without being made. That is a flag on a body, not a
  separate concept.
- A split produces bodies before anyone has decided what they are.

So the working material is bodies, drawn freely, and making a component is the
sorting step. It can come late. Promoting is an act, not a mode you have to enter
before you draw.

Component and instance separate as soon as something exists twice: two buttons,
or the same housing in two places. Fusion creates a component's first instance
without saying so, which is a large part of why the two are hard to tell apart
there. Here an instance is always a visible thing.

**An assembly is not a fourth thing.** It is a component whose contents include
instances of other components. A component may hold bodies, instances, or both,
and the product is just the outermost component.

## Why components also unlock rotation

`solid.move` is translation only, because faces are found by normal and rank and
edges by their fraction of the bounding box, and rotation changes both
(`editing-the-chain.md`, *Moving a body*). That stays true inside a feature chain.

A component's chain is evaluated in the component's own frame, and an instance's
placement is applied to the *finished* result. The naming never sees the
transform. So an instance can be rotated freely, and every joint needs that,
without touching how a face or an edge is found.

## Bodies need an identity

Today a body is whatever geometry output nothing downstream uses (`planDisplay`
in `src/core/display.ts`). It has no name and nothing to hold on to: a union
makes two bodies into one without recording it. A structure tree, a component's
list of bodies and a joint's reference to "the cap" all need something stable.

The rule proposed:

- A body is **born** where a solid comes into being from something that is not a
  solid: an extrude whose operation is *New body*, or one output of a split. Its
  identity is that origin, the node id and port id.
- It is **carried** through every feature a solid passes through, by the
  convention `editing-the-chain.md` already relies on: the first input of the
  right type is the thing being modified. A fillet, a shell or a move keeps the
  body it is given.
- In a **join**, **cut** or **intersect**, the target keeps its identity and the
  tool is consumed. A body consumed as a tool disappears from the tree, exactly as
  it disappears from the screen.
- Its **name** is the label on its origin node until someone renames the body.
  Renaming a body renames that node, so the tree and the graph never disagree.

## Several bodies from one node

`planDisplay` returns one `Shown` per node, and picking, the right-click menu and
highlighting all map a body on screen back to a node. A split makes two bodies
from one node, so all of that has to work per output port. This is the first
piece of work, because everything after it rests on it, and it is invisible on
its own.

## Splitting

In practice splits are by planes, and somewhat often by surfaces.

**By a plane.** The two outputs are named by side: **Front** (the side the
plane's normal points to) and **Back**. Naming by side needs no ranking of pieces
and stays right when the body changes shape. If one side has several disjoint
pieces they leave on that port together. A later *Separate* node can divide them,
ranking by centroid as faces are ranked by normal.

**By a surface.** Any surface body can be the tool: an extruded open curve, an
offset of a face, a face copied off another body and extended. Where these come
from is the next section. A surface has an orientation just as a plane has a
normal, so **Front** and **Back** still name the outputs. Each piece is
classified by which side of the surface a point inside it lies on.

**Kernel.** `BRepAlgoAPI_Splitter` takes faces and shells as tools and is the
natural call. It has to be probed before it is relied on, like everything else
here. The fallback for planes is two booleans against a half-space, which uses
operations already proven. Either way the result is checked, not trusted. The
volumes of the pieces must add up to the original's. A surface that does not
fully cross the body notches it instead of dividing it, and the node must say so
rather than hand on an uncut body.

### Each piece is a node of its own (built)

Testing found that a split making two bodies from one node fights everything
that is per node. The eye is per node, so hiding and showing a split hides and
shows both halves, and *Show* forces on screen a half that a later Move has
already replaced. The owner's answer, agreed: **a split makes a node per
piece.**

- Split Body does the cutting and shows nothing of its own.
- Creating it also creates one piece node per side — *Front* and *Back*, named
  as the dialog names them — wired from its outputs. A piece node is a plain
  pass-through that stands for one body.
- Hiding, renaming, the Structure panel's rows, Move, Fillet and everything
  else attach to the piece nodes. Each piece has its own eye.
- What stays per port underneath (`BodyKey`) stays: a node may still make two
  bodies, and the viewport still keys by port. This is about what the person
  handles, not about the plumbing.

As built (`src/core/pieces.ts`, the `solid.piece` node in `src/nodes/split.ts`):

- **A piece is a pass-through with a handle of its own.** Handing on the
  split's own handle would give the shape two owners and the cache would free
  it twice; the piece hands on `Oriented(Orientation_1())`, a copy by value of
  the same shape. `Location_1` was the first try: it is a reference into the
  shape, not a copy.
- **A piece is where its body is born**, so the Structure panel names it, and
  renaming a row renames the piece. Split Body's name fields write the pieces'
  names; the split's own `frontName`/`backName` are kept only so old files
  open, and are moved onto the pieces and cleared when they do.
- **The split has no eye and no Hide or Show** once it has pieces: showing it
  would force on screen a half a later feature replaced, which was the bug.
- **Deleting the split takes its pieces**, healed out first, so what was built
  on the front is built on the whole body after, as with the split suppressed;
  what was on the back is left without an input. A surface split's pieces are
  made the same way.
- **A file saved before pieces gains them on opening**, with the names and the
  hiding it gave its halves.

## Surface modelling

Splitting by a surface needs surfaces, and surfaces are worth having for their
own sake: a shape that is hard to describe as a solid is often easy as sheets
that are trimmed, joined and then closed into a solid. wireCAD has none today.
Every sheet it makes becomes a face of a solid.

### A body is a solid or a sheet

A **surface body** is a body like any other: born, named, carried through
features, put in a component, shown in the tree. It is open (a sheet, or several
sheets sewn together) instead of closed. Fusion keeps them in the same list for
the same reason.

That reverses something these notes said earlier. They proposed a `surface` type
on the wires, separate from `geometry`, so a split could not be handed a solid by
mistake. But Move, Delete face, Split and the library should take either, and
what a Move produces is whatever it was given, which no wire type can know before
evaluation. So:

- **One `geometry` type on the wires.** The value says what it is: a solid or a
  sheet.
- **Ports that need one or the other check at evaluation** and say so: *Thicken
  needs a surface; this is a solid*. This is the same kind of honest refusal a
  fillet gives today when an edge cannot be rounded.
- **A node whose output form is fixed may declare it** (*Patch* always makes a
  sheet). The editor can then dim ports that could never accept it while a wire
  is being dragged. This is a hint, not a type rule.

### What surface modelling needs underneath

- **Open sketch curves.** Sketches report a loose end as an error today, because
  a profile has to close. A sketch's output has to be able to be a *curve*: an open
  chain, or several. Whether the output is a profile or a curve depends on what it
  is drawn as, not on what reads it. A closed loop can be used as either.
- **Arcs and splines in sketches.** Today a sketch has lines and circles. Surfaces
  built from straight lines are flat or ruled. A revolve gets curvature from
  lines, but a loft or sweep that is meant to be smooth needs curved sections.
  Arcs first; splines are the larger job, because the sketch solver has to hold
  their control points.
- **Picking edges and faces of sheets.** Patch, Stitch and Extend work on the
  *boundary* edges of a sheet, so edge picking must offer them and tell them
  apart from edges shared by two faces. Face and edge naming (normal and rank,
  bounding-box fraction) works on sheets unchanged.
- **Drawing sheets.** A sheet is seen from both sides, so it is drawn two-sided,
  with its back a different tint so its orientation can be read. The orientation
  is what decides Front and Back in a split and which way Thicken grows. It is
  opaque and part of the model, so it is classed as a body in `Viewport.draw`,
  and occlusion and path tracing have to cope with two-sided faces.
- **Exporting sheets.** STEP carries them. STL is for printing, and an open sheet
  cannot be printed, so STL export leaves sheets out and says so.

### The operations

Each is a node like any other, with a dialog and a live preview. The OCCT class
named beside each is the likely call, not a verified one: each is probed before
it is built on, because a listed API is not necessarily a bound one and nothing
in this kernel throws when it fails.

**Making surfaces**

| Operation | What it does | Likely kernel call |
|---|---|---|
| Extrude (surface) | An open curve swept straight into a sheet. The existing Extrude gains a *New surface* operation, not a separate node | `BRepPrimAPI_MakePrism` on a wire |
| Revolve | A curve turned about an axis. Solids want this too: wireCAD cannot revolve a solid yet either | `BRepPrimAPI_MakeRevol` |
| Copy face | A face of a body, taken off as a sheet | the face itself, copied |
| Offset surface | A sheet or faces moved along their normals | `BRepOffsetAPI_MakeOffsetShape` |
| Patch | A sheet filling a closed loop of edges, optionally matching its neighbours' tangency | `BRepOffsetAPI_MakeFilling` |
| Ruled | The straight-lined sheet between two curves | `BRepFill::Face`, or a two-section loft, ruled |
| Loft | A sheet or solid through several sections | `BRepOffsetAPI_ThruSections` |
| Sweep | A section carried along a path | `BRepOffsetAPI_MakePipeShell` |

**Editing surfaces**

| Operation | What it does | Likely kernel call |
|---|---|---|
| Trim | Cut a sheet with another sheet or a plane and keep one side. It is Split, applied to a sheet, with one side kept | `BRepAlgoAPI_Splitter` |
| Extend | Grow a sheet past a boundary edge, naturally or as a straight continuation | to be found; `BRepLib` has a face extension in recent versions |
| Delete face | Already exists for solids, where it heals or refuses. On a sheet it simply removes the face | existing |
| Reverse normal | Flip a sheet's orientation | `TopoDS_Shape::Reversed` |
| Stitch | Sew sheets that meet edge to edge into one. If the result is closed it becomes a solid, and the node says which it made | `BRepBuilderAPI_Sewing`, then `BRepBuilderAPI_MakeSolid` |
| Unstitch | Take a body apart into its faces as sheets | an explorer over faces |
| Thicken | Give a sheet thickness, making a solid, inward, outward or both | `BRepOffsetAPI_MakeThickSolid` |

**Between surfaces and solids**

| Operation | What it does | Likely kernel call |
|---|---|---|
| Split Body by a surface | Above | `BRepAlgoAPI_Splitter` |
| Replace face | A face of a solid swapped for a sheet, the solid filled or cut to meet it. Built as a split by the sheet, extended, with one side kept, and not as a separate algorithm | as Split |
| Boundary fill | The solid enclosed by a set of sheets and solids: pick the cells to keep | `BOPAlgo_MakerVolume` |

Several of these are compositions of others. Trim is a split that keeps a side,
and Replace face is a split by an extended sheet. Building them that way means
one algorithm to make reliable rather than three, and the graph shows what was
done.

### Order

The owner splits by surfaces fairly often, so the first surfaces are the ones a
split needs. Beyond that the order follows what each makes possible:

1. Open curves; Extrude (surface); Copy face; Offset surface. That is enough to
   split by a surface.
2. Thicken and Stitch: the ways out of surfaces and back into solids. (Built.)
3. Trim, Extend, Reverse normal, Delete face on sheets.
4. Revolve, Ruled, Loft, Patch, with arcs in sketches. (Arcs and a Tangent
   relation are built.)
5. Sweep and Replace face; splines in sketches. (Splines are built, and a
   spline's end can be held tangent, with a weight.)
6. Boundary fill.

## Components in the graph

Groups (`src/core/groups.ts`) are already most of a component boundary:

- they gather a set of nodes;
- their ports are the wires that cross them;
- `planGroup` refuses a set that a wire leaves and comes back into.

That last rule is exactly what a definition needs, because a definition that
reads its own output through the outside world is a cycle.

A component is therefore a group **promoted** from presentation to meaning. It
gains:

- a **local origin**, a frame its chain is evaluated in;
- an **interface**: named inputs (parameters it accepts) and named outputs (the
  bodies it is made of, and anything it publishes for others to build on; see
  below);
- the flag per body for *made* or *tool only*.

Promotion is the point where grouping stops being presentation only. A plain
group still never reaches the evaluator's hash. A component's interface does,
because it changes what can be wired to what.

## Instances

An instance is a node that names a component and holds:

- a **placement**: a full rigid transform, rotation included;
- **parameter values** for the component's inputs, defaulting to the
  definition's own.

The evaluator is content addressed, so two instances with equal parameters hash
equally and are computed once. The placement is kept out of the hash, as a
dragged dimension's position is (`cosmetic` ports), so moving an instance never
rebuilds geometry. That matters for joints, which move instances continuously.

Evaluating a definition with someone else's parameters means the evaluator can
run a subgraph as a function: substitute the instance's values for the
component's inputs and evaluate the cone of its outputs. The definition's own
nodes, evaluated where they stand, are its default configuration. How that is
implemented, as a substitution or as a copy, is a decision for that piece and is
left open here.

## In-context references, and why they are not built

Other modellers let you open a part while it sits in the assembly and draw on the
geometry around it: sketch the PCB's mounting holes on the housing's bosses, *as
the bosses are positioned in the assembly*. That builds a chain

```
housing geometry → joint solve → housing's placement → PCB sketch → PCB geometry
```

and it is where assemblies go fragile:

1. **Order.** The PCB cannot be evaluated without first solving the assembly, so
   editing one part needs the whole product loaded and solved.
2. **Ambiguity.** If the housing is placed twice, nothing in the reference says
   which copy the PCB was measured from.
3. **Cycles.** If a joint mates to a PCB face whose position depends on the
   housing's placement, the solve depends on its own output. Other tools handle
   that with a rebuild order and hope.
4. **Reaching in.** The reference points at a face inside another part by its
   topological name. A change to the housing can silently move it to a different
   face. SolidWorks calls these *external references*, and they are the usual
   cause of a broken assembly.

The alternative, which is what is built here, is **publishing**. The housing puts
the facts others may depend on onto its interface as named outputs, in its own
frame: a *mount pattern* (a list of points or frames), a *boss spacing*, a *lid
seat* plane. The PCB component takes those as ordinary inputs. Data flows

```
housing definition → PCB definition
```

and never passes through the assembly. The joints come afterwards: they mate the
PCB's mount frame to the housing's, consuming geometry and never producing it.

In this graph that is just wires between interfaces, and the graph gives three
things other tools lack:

- the dependency is a wire you can see;
- the evaluator's acyclicity makes the loop impossible to build at all, rather
  than detected after the fact;
- the name the PCB depends on is one the housing *promised* to keep, not a face
  it happens to have today.

Topological naming is still used, but only inside the housing, where a change and
its consequences are in one place.

## Joints

Joints are for **positioning and motion**, both.

They are a second solver, separate from the evaluator. It acts only on the
placements of instances inside one component. It never edits the feature graph
and never rebuilds geometry. A joint lives in the component that contains both of
the instances it joins, and refers to them by path when they are nested deeper.

A joint is two **mate frames** and a set of allowed motions. A mate frame is a
point and axes, taken from a face or edge of a component (by the existing naming,
in the component's own frame) or published on its interface. The kinds:

| Joint | Free motion |
|---|---|
| Rigid | none |
| Slider | travel along one axis |
| Revolute | turn about one axis |
| Cylindrical | travel along and turn about one axis |
| Planar | slide in a plane, turn about its normal |
| Ball | turn about a point |
| **Insertion** | see below |

**Limits are inequalities from the start.** A slider's travel and a hinge's angle
are bounds, not equations. The solver handles bounds from the beginning, so the
joint the owner asked for below needs no special machinery added later.

**Insertion** is a box lid: it can be lifted off and put back on, travels freely
above the box, and cannot go down into it. Formally it is a one-sided
(unilateral) constraint, and it changes with height:

- **Seated, or within the engagement depth:** a slider along the seat's normal,
  held sideways and against turning by the lip, with a lower limit at the seat.
- **Above the engagement depth:** free in all six directions.
- **Brought back near the seat:** it is captured and engages again, within a
  tolerance.

The same joint covers a lid on a box, a plug in a socket, a peg in a hole and a
cap on a pen. It is chosen over general collision. Collision between solids during
a drag works for any shape but is expensive and jittery, and it has no notion of
being *seated*. Collision checking can come later as a separate check (do these
overlap?) rather than a constraint.

**What a solver of placements gets wrong**, and the defences:

- A mate can be satisfied aligned or anti-aligned. The flip is stored on the
  joint, not rediscovered.
- A drag can jump to another solution. Every solve starts from the previous
  placements, never from scratch.
- Over-constraint is reported, naming the joints in conflict, as the sketch
  solver reports a sketch that cannot be satisfied.

**Pose is document data.** Where each joint currently sits (the slider's position,
the hinge's angle) is saved and undone with the document. It is outside the
geometry hash, like a placement.

## Variants

Two kinds, both wanted:

- **Configurations: same design, different numbers.** A 6 mm button and an 8 mm
  one. One definition, several named sets of parameter values. An instance chooses
  one. This is the common case and is built first. With instances already taking
  parameter values, a configuration is a saved, named set of them.
- **Alternatives: different designs, same fit.** A round button and a square one
  with a light pipe: two unrelated definitions that both fit the same hole.
  Swapping changes which definition an instance names. That is only safe if the
  two publish the same interface, the same named outputs and mate frames, so that
  every joint and wire attached to the instance still finds what it was attached
  to. An interface becomes something a component can declare it satisfies, and
  the swap is refused, saying what is missing, when it does not. This is the
  ambitious one, and it waits until interfaces have proven themselves through
  publishing.

## The library

**A repository of saved designs, across machines, from which a single component
can be taken, with its nodes, into another design.**

This is the place where Fusion struggles, and the reason is hidden context: a
component there is full of sketches on other parts' faces, projected edges and
in-context references, and pulling it out breaks them. Here a component is a
subgraph, and what it depends on is its upstream wires, which can be computed.

**Taking a component** means taking its nodes plus whatever upstream nodes outside
it they read. Before anything is imported, the tool says exactly what that is:
*needs Housing's lid-seat plane, and Wall thickness*. Then each dependency is
either brought along or left as an open input, to be wired in the new design. A
component built against published interfaces comes across cleanly. One built by
reaching into its neighbours drags baggage, and the import shows how much before
it is committed. That makes "how reusable is this part" something measured rather
than guessed.

Two meanings, distinguished from the start even though only one is built first:

- **Copy.** The nodes become the new design's own and may diverge. Built first.
  The copy records where it came from: the source design and a hash of the
  subgraph. That way *the library's version has changed: update?* can later be
  offered as a comparison, not a guess.
- **Link.** The design refers to a version in the library, and changes arrive when
  accepted. Content addressing suits this: a version *is* a hash, and two designs
  using the same version share the result.

**Storage: a private GitHub repository, decided.** Today a design is a `.json`
file, plus an autosave in the browser's local storage. The hosted copy is a
static GitHub Pages site with no server, and the library has to work across
machines, so it needs storage outside the browser. Three were weighed:

| | Across machines | Two machines saving one design | History | Needs |
|---|---|---|---|---|
| A synced folder, through the browser's file-system access | Only with the sync client; Chromium only; no phone | Both kept as a "conflicted copy", silently | None | Nothing |
| **A GitHub repository, through its API** | Any browser, phone included | **A stale save is refused** | **Every save is a commit** | A token pasted once |
| A hosted database service | Yes | As built | To be built | An account, a schema, perhaps cost |

GitHub wins on the three that matter most here:

- **Stale writes are refused.** GitHub's contents API replaces a file only when
  told which version is being replaced. A laptop saving over a change made on the
  desktop is refused, and wireCAD can say so. A synced folder does the opposite:
  it keeps both and tells no one.
- **Versions already exist.** Library links (piece 14) need "this design uses
  version X of the button". A commit is that, so links point at commits rather
  than at a versioning scheme of our own.
- **No server.** `api.github.com` accepts requests from a page, so the Pages
  site can talk to it directly.

What it costs, and the answers:

- **Sign-in.** GitHub's OAuth token exchange does not accept requests from a
  page, so a "Sign in with GitHub" button needs a server. Until there is one, the
  owner makes a **fine-grained personal access token**, limited to the library
  repository, with *Contents: read and write* and nothing else, and pastes it in
  once. A small Cloudflare Worker could add a real sign-in later without changing
  anything else.
- **The token lives in the browser's storage**, where anything that ever ran
  script on the hosted page could read it. Limiting it to one private repository
  limits what that could reach.
- **Large files.** The API takes files up to about 100 MB. Designs are small; STEP
  imports (piece 16) may not be, and Git LFS is the answer if they come to need it.
- **No live co-editing.** Several people editing one design at the same moment
  would need a hosted database. Nothing planned needs that.

How it works:

- **Saving to the library is a deliberate act**, one commit per save. Autosave
  stays local: a commit per autosave would bury the history in noise.
- **One save, one commit, however many files.** A design and the component
  versions it adds are written through the Git Data API (blobs, a tree, a commit,
  then the branch moved), so a save is never half written.
- **A local cache** in IndexedDB holds what has been opened, so the library is
  fast and readable offline.
- **Files are written to be diffed**: keys in a fixed order and indented, so a
  commit's diff reads as what changed in the design.
- **The store is behind a small interface** (list, read, write with the version
  being replaced), so a synced folder can be added later as a second store
  without touching anything else.

The library repository is laid out as:

```
designs/<name>.json       one design
components/<hash>.json    a component's subgraph, named by its content hash
index.json                names, descriptions and thumbnails, for browsing
```

The format is plain files whatever the store, so that a designer's library can
outlive any one place it is kept.

**What was built first (designs, not yet components).** The store
(`src/library/github.ts`) writes every save as one commit through the Git Data
API and refuses a save whose files have changed since they were read; the
library (`src/library/library.ts`) and its panel (`src/ui/library-panel.ts`)
add folders, moves, deletes and versions. Where it departs from the plan above:

- **Layout.** `designs/<folders>/<name>.json`, each with `<name>.png` beside
  it. No `index.json`: the branch's tree already lists everything in one
  request, and an index would be a second thing to keep in step. An empty
  folder holds a `.keep`.
- **Versions across moves.** GitHub's per-path history stops at a rename, so a
  move's commit message carries `wirecad-moved: <from> -> <to>` lines, and the
  version list follows them back.
- **No IndexedDB cache yet.** Blobs are cached in memory by hash for the
  session; the library is not readable offline.
- **An old version is restored by saving it**, which makes it the newest; there
  is no separate restore that rewrites history.

## The structure tree

The tree on the left lists the product: components, the instances in them, the
bodies they are made of, and the joints. It is a **second editor**, not a
read-only picture. The README already describes the toolbar and the wire diagram
as two views of one document, and the tree is a third.

So every gesture in the tree is translated into a legal graph edit:

- dragging a body into another component moves its chain's nodes, from its origin
  to its last feature, into that component's subgraph, rewiring the interface as
  needed;
- dragging a component into another makes an instance there;
- renaming, reordering and creating components are graph edits like any other.

A gesture with no legal translation is refused with the reason, the way grouping
already refuses: for example, *Cap is built on a face inside Button*. The tree
takes its picture of the graph from the same function the graph editor uses, as
the layout and the editor both take a group's state from `groupDisplay`, so the
two cannot disagree.

The tree is shown read-only first (piece 2) and becomes an editor once there are
components to edit (piece 7). The owner is not yet certain this is right, and the
read-only stage is where it can be judged before the work of editing is spent.

## What is deliberately not built

- **In-context references through the assembly.** Publishing replaces them (see
  above). If a case turns up that publishing cannot express, it is written down
  here before anything is built for it.
- **Rotation inside a feature chain.** Rotation lives on instances.
- **Collision as a constraint.** Insertion joints cover the case that motivated
  it, and overlap is a check, not a joint.

## The pieces

| # | Piece | Needs | Status |
|---|-------|-------|--------|
| 1 | A node can show, pick and highlight more than one body (per port, not per node) | — | **done** |
| 2 | Bodies have an identity and a name; read-only Structure panel | 1 | **done** |
| 3 | Split Body by a plane: Front and Back, volumes checked | 1 | **done** |
| 4 | Surface bodies: open sketch curves; sheets drawn two-sided; Extrude (surface), Copy face, Offset surface | 1 | **done** |
| 5 | Split Body by a surface; refusing a surface that does not cross | 3, 4 | **done** |
| 5a | Thicken and Stitch | 4 | **done** |
| 5b | Trim, Extend, Reverse normal, Delete face on sheets | 4, 5 | not started |
| 5c | Arcs in sketches; Revolve (solid and surface), Ruled, Loft, Patch | 4 | arcs and Tangent **done** (pull requests 47, 48); Revolve **done**; Ruled, Loft, Patch not started |
| 5d | Splines in sketches; Sweep; Replace face | 5c | splines and spline end tangency with a weight **done**; the rest not started |
| 5e | Boundary fill | 5a | not started |
| 6 | Components: promote a group; local origin; interface; multi-body; tool-only flag | 2 | not started |
| 7 | The Structure tree as an editor | 2, 6 | not started |
| 8 | Instances: a component placed with a full transform and its own parameters, sharing cache | 6 | not started |
| 9 | Published outputs: points, frames and planes on an interface, wired between components | 6 | not started |
| 10 | Joint solver: rigid, slider, revolute, cylindrical, planar, ball, with limits; pose saved | 8 | not started |
| 11 | Insertion joint | 10 | not started |
| 12 | Configurations | 8 | not started |
| 13 | Library in a GitHub repository: save designs; take a component with its dependencies, by copy | 6 | designs built (folders, versions, moves); components not started |
| 14 | Library links: versions by hash, offered updates | 13 | not started |
| 15 | Alternatives: declared interfaces, checked swaps | 9, 12 | not started |
| 16 | STEP import as a reference component, not editable | 6 | not started |

Pieces 1 to 3 went in together, as the first useful change: bodies with names,
and splitting by a plane.

Piece 1 was the large one, and it was not in the kernel. Every place that meant
"a body" said it with a node id: meshes, picks, ghosts, chosen edges, the edge
picking source, the extrude's default target, operands, export. The key became
`BodyKey`, `node/port`, branded so the compiler found each place rather than a
test. What stayed per node was decided by asking whether it is about the node
or about something it made: the eye, rolling back and the pins the worker is
asked for are about the node; ghosts became per body, because a preview that
replaces one half of a split must not ghost the other. An operand now
remembers its port, and the dropdown lists one entry per body.

One thing the reasoning above missed: selecting a node in the graph shows what
it made as a ghost when something has since replaced it. Clicking *one* body of
a split, already on screen, ghosted the node, which put up the other half
where it was before a later move. A single body that is already the model has
nothing to bring back, so it brings back nothing.

The extrude's default rule turned out not to care what it was choosing
between. It is generic over the id now, and given body keys.

Piece 2 lists bodies from the graph, not from the screen: a body hidden with
the eye is still part of the design. Born, carried and consumed are as written
under *Bodies need an identity*, and one ordering rule was found by a test: two
bodies born at one node keep the order of its outputs, or the half worked on
last would move to the bottom of the list.

Piece 3 uses `BRepAlgoAPI_Splitter`, probed first: it is bound, a plane that
misses or only grazes a face hands back one untouched solid, and a face that
stops short of the body notches it without dividing it. So the cutting face is
sized from the body's own extent, and the result is held to what a cut must be:
something on each side, and pieces that add up to the body. Classifying pieces
by their centre of mass is exact for a plane, because a half-space is convex;
it will not be for a surface, and piece 5 needs its own rule.

Suppressing a split hands the whole body on through *Front* and nothing through
*Back*. That is the honest reading of "this split did not happen", and what was
built on the back half says it has nothing to work on rather than being given
a guess. The surface pieces, 4 to 5e, depend only on piece 1. They
can be done alongside components, or before them if surfaces become pressing.

The owner chose surfaces next, before components. Piece 4 went in as written,
with these found on the way:

- **Which way a curve runs is which way its surface faces.** A chain was first
  walked from whichever loose end the walk met first, so a surface's front was
  an accident of map order. A chain now runs the way its first-drawn line was
  drawn, and drawing a curve backwards is how a surface is turned over until
  *Reverse normal* exists. A test the first version got wrong found it: an L's
  two walls turn together, so from any one camera both show the same side.
- **A sheet's back is coloured in the shader**, by `gl_FrontFacing`, on one
  two-sided material. Three has no back colour of its own, and two meshes per
  sheet would have doubled picking and fought over depth.
- **Reading a body is not replacing it.** Copy Face and Offset Surface make a
  body out of one they leave alone, which the rule "a body is replaced by what
  makes geometry from it" got wrong. An input port can now say `keeps`: it is
  not a replacement for display, not the carried body for identity, and not a
  way through when the node is suppressed — a held-back Copy Face makes
  nothing rather than handing the block on as a "surface".
- **Solid and sheet are asked of the shape** (`src/geometry/forms.ts`), as the
  plan above said, and the solid-only features ask before the kernel is given
  a sheet it would answer wrongly without a word.
- **`compoundOf` hands one shape back as itself.** Freeing what went into a
  compound after building it freed the result when there was only one. Found
  by the first kernel test, in seconds rather than a browser run.
- **The extrude's contact probe ignores curves**: only closed faces can run
  into a body or stand on one, and a sheet is not offered as something to join.

Piece 5 is the same Split Body node with a *Surface* input beside *Plane*,
exactly one of them wired. What it needed:

- **Sides from shared boundary, not from centres.** Piece 3 classified pieces
  by their centre of mass, exact for a plane and wrong for a bend: the piece
  outside an L-shaped cut is an L, and its centre says nothing. Every piece of
  a cut has part of its boundary on the surface it was cut by, and there its
  outward normal points against the surface's front if the piece is in front.
  `src/geometry/sides.ts` does this on meshes, weighted by area, so it is
  tested without the kernel; a kernel test cuts a corner out of a block with
  a bent sheet and places the L in front.
- **The surface is used as it is.** A plane is made into a face large enough
  to pass through; a surface is not grown, so one that stops inside the body
  notches it, the splitter hands back one piece, and the split refuses. *Extend*
  (piece 5b) is what will make a short surface long enough.
- **The tool stays.** The surface input `keeps`, so the sheet a body was cut
  with is still on screen and in the structure afterwards.
- **A dialog with two optional tools must not preview with neither.** Built
  with only the body chosen, the preview failed and, since a split replaces its
  body, took the body off screen while it waited. A spec can now say `oneOf`:
  of these optional operands, at least one before anything is built.

### Thickening a sheet (built)

Thicken is a node on the Surface tab: a sheet in, a solid out, grown along its
front, behind it, or about it. The sheet becomes the solid — its input does
not `keep` it — so the body keeps its name and colour and is not listed twice.

The kernel could not do it. Each way it offers was probed first:

- `BRepOffset_MakeOffset`, which has the thickening flag, is not bound.
- `BRepOffsetAPI_MakeOffsetShape.PerformByJoin` is bound in its older form,
  without that flag: asked to thicken, it hands back the offset sheet.
- `BRepOffsetAPI_MakeThickSolid.MakeThickSolidBySimple` throws on a single
  face, and `BRepOffset_MakeSimpleOffset` refuses a flat sheet and builds a
  bent one with walls running below where the sheet stands — a solid of the
  wrong size, reported as done.

So the solid is assembled (`src/geometry/thicken.ts`): the sheet offset to each
side of the thickness by the call Offset Surface already makes, a ruled wall
(`BRepFill.Face`) between each edge of the one's boundary and its partner on
the other's, the lot sewn (`BRepBuilderAPI_Sewing`) and the shell made a solid,
turned outward if it measured negative. What was found doing it:

- **Edges are paired by where they lie.** Lofting one boundary loop to the
  other pairs edges from wherever each loop starts: the walls twisted, and an
  L came out 17% light with nothing said. Every rotation and direction of one
  loop against the other is tried, and the nearest kept.
- **Sewing changes what it is given.** It raised the tolerance of the copied
  face's edges to 30 mm — and that face is another node's cached output. It is
  given copies.
- **A face copied off a body keeps the body's placement** as a location, not
  in its surface, and sewn beside offsets that have none it came back as loose
  faces. The copies have their placement built into their geometry.
- **The result is held to what a thickening is**: about the sheet's area times
  the thickness. Exact when flat; a curve and a corner move it a little.
  Anything far off is refused rather than handed on.
- An offset with arcs at a corner adds a face, and the two boundaries would no
  longer pair; the offsets are mitred (`GeomAbs_Intersection`), and a corner
  is mitred in the solid too.

### Stitching sheets (built)

*Stitch* is one node taking any number of surfaces, chosen over a node per
pair because a closed body is usually several sheets at once.

- **A slot is always free.** The node grows `surface1`, `surface2`, … from a
  hidden count it holds; the graph keeps that count at one more than the last
  slot wired (`NodeSchema.grows`, `Graph.regrow`). An empty spare slot is kept
  out of the hash, so growing rebuilds nothing.
- **Sewing is the kernel's own** (`BRepBuilderAPI_Sewing`), given copies as
  Thicken's are, then held to what it should have made: every face given
  comes back, and in one piece. A face that met nothing comes back loose
  rather than as a shell of its own, so pieces are counted as shells plus
  faces in none. No free edges means closed: the shell is made a solid and
  turned out if it measures negative.
- **The preview hides what it sews**, so a surface taken cannot be clicked
  again to drop it; the dialog lists each with a × instead.

## The owner's second round of testing

Reported after pieces 1 to 5, arcs and splines, with the order agreed. Each is
a row in `docs/to-test.md` until it merges.

1. **Small fixes and picking in the view.**
   - Hide and Show in a Structure panel row's right-click menu.
   - Every plane in the design drawn in the view, not only the three at the
     origin, and clickable wherever a plane is asked for (Split Body, Create
     Sketch, Offset Plane). Today only the origin planes are drawn for good
     and clickable; any other is drawn only while it is the one chosen.
   - A sketch's curves and regions clickable wherever a profile is asked for
     (Extrude, Extrude Surface). Today nothing in the view stands for a
     sketch, so it is chosen from the list.
   - The Tangent button refuses a spline with a message in the sketch panel's
     hint line, which is easy to miss; it should say that splines are not
     supported yet, until 4 lands.
   Built. What it needed: a plane the design makes is laid across the
   bodies, so it stands in front of part of every body it crosses, and the
   first run of the suite clicked the plane when it meant the block. Over a
   body, a drawn plane takes the click only while a plane is asked for; with
   a profile asked for, sketches come before planes and bodies, an extruded
   sketch included.
2. **Split pieces as nodes** (above, under *Splitting*). Fixes the report that
   showing a split again brought back a half a Move had replaced. Built.
3. **Edge and face lists folded into their feature nodes.** The `edges` node
   feeding Fillet and Chamfer, and Shell's open-face list, are clutter. The
   list lives on the feature node; an expand button on it brings the list out
   as its own node, for wiring it elsewhere, and folds it back.
   Built: the list is an input of the feature (`edges` on Fillet and Chamfer,
   `open` on Shell, whose first face keeps its four old ports for older files),
   drawn as one row with a count and an *expand*/*fold* button
   (`src/core/lists.ts`). A list read by a second feature refuses to fold.
   Files with the old nodes have them folded in when they open.
4. **Spline end tangency with a weight.** Tangent accepts a spline and a line
   or arc that share an end. The spline leaves the shared point along the
   other's direction there. A weight per end, 1 by default, scales how long
   its handle is: larger holds the direction longer before turning to the
   next point. The weight is a driven number, so it becomes a port like a
   dimension. Built into the spline's poles (`polesOf` in
   `src/sketch/spline.ts`) rather than solved for, so it is exact and cannot
   fight other rules; each end has its own, so a spline can run smoothly
   between two arcs. Built: a `splineTangent` rule names the spline, the
   other, the end, and its weight's dimension (`weight1`, ...). The rule names
   the end because a spline closed by one line shares both with it; Tangent
   picked again holds the second. At weight 1 the handle reaches a third of
   the way to the next point.

## Open questions

- **How an instance with its own parameters is evaluated**: a substitution into
  the definition's subgraph, or a copy of it (piece 8).
- **Whether the tree as an editor is right** (piece 7). Judged once the read-only
  tree exists.
- **Where a joint's mate frame comes from when nothing is published**: a picked
  face is convenient and brings topological naming back into the assembly. It may
  be enough to allow it but mark it, the way an unpublished dependency is shown
  on import.
