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

**By a surface.** wireCAD has no surfaces today. Every sheet it makes becomes a
face of a solid. A splitting surface needs a source, roughly in order of use:

1. **An open sketch curve, extruded.** Sketches currently report a loose end as an
   error, because a profile must close. An open chain has to become legal when the
   consumer wants a curve rather than a profile, which is a change to what a
   sketch's output means, not just a relaxed check.
2. **An offset of an existing face**, for a parting line that follows a curved top.
3. **A face of another body, extended** past its edges.
4. Lofts and sweeps, later.

That needs a `surface` value on the wires, distinct from `geometry` (a solid) and
`sketch` (a profile), so that a split cannot be handed a solid by mistake, and so
that surfaces are drawn as sheets, not as bodies.

A surface has an orientation just as a plane has a normal, so **Front** and
**Back** still name the outputs. Each piece is classified by which side of the
surface a point inside it lies on.

**Kernel.** `BRepAlgoAPI_Splitter` takes faces and shells as tools and is the
natural call. It has to be probed before it is relied on, like everything else
here. The fallback for planes is two booleans against a half-space, which uses
operations already proven. Either way the result is checked, not trusted. The
volumes of the pieces must add up to the original's. A surface that does not
fully cross the body notches it instead of dividing it, and the node must say so
rather than hand on an uncut body.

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

**Storage.** Today a design is a `.json` file, plus an autosave in the browser's
local storage. The hosted copy is a static GitHub Pages site with no server, and
the library has to work across machines, so it needs storage outside the browser.
The candidates:

| | Across machines | Needs | Against |
|---|---|---|---|
| A folder on disk, through the browser's file-system access | Only if the folder is synced (Dropbox, OneDrive, iCloud) | Chromium | Sync conflicts are the sync client's to resolve, silently |
| A GitHub repository, through its API | Yes | A token pasted once; GitHub's API accepts calls from a page, its sign-in flow does not | History and conflicts come with it, but only for someone with GitHub |
| A hosted store (S3-like, or a small database service) | Yes | An account and a key, or a small server | Something to run and pay for |

This is undecided. Whatever is chosen, the library's format is plain files, one
per design, with component versions named by hash, so that the store can be
changed without changing the format. A designer's library should outlive any one
place it is kept.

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
| 1 | A node can show, pick and highlight more than one body (per port, not per node) | — | not started |
| 2 | Bodies have an identity and a name; read-only Structure panel | 1 | not started |
| 3 | Split Body by a plane: Front and Back, volumes checked | 1 | not started |
| 4 | Open sketch chains; a `surface` value; extruded curve and offset face as surfaces | — | not started |
| 5 | Split Body by a surface; refusing a surface that does not cross | 3, 4 | not started |
| 6 | Components: promote a group; local origin; interface; multi-body; tool-only flag | 2 | not started |
| 7 | The Structure tree as an editor | 2, 6 | not started |
| 8 | Instances: a component placed with a full transform and its own parameters, sharing cache | 6 | not started |
| 9 | Published outputs: points, frames and planes on an interface, wired between components | 6 | not started |
| 10 | Joint solver: rigid, slider, revolute, cylindrical, planar, ball, with limits; pose saved | 8 | not started |
| 11 | Insertion joint | 10 | not started |
| 12 | Configurations | 8 | not started |
| 13 | Library: store chosen; save designs; take a component with its dependencies, by copy | 6 | not started |
| 14 | Library links: versions by hash, offered updates | 13 | not started |
| 15 | Alternatives: declared interfaces, checked swaps | 9, 12 | not started |
| 16 | STEP import as a reference component, not editable | 6 | not started |

Pieces 1 to 3 are a first useful change on their own: bodies with names, and
splitting by a plane. Piece 4 is independent of everything else and can be done
whenever surfaces become pressing.

## Open questions

- **The store for the library** (piece 13). See *Storage*.
- **How an instance with its own parameters is evaluated**: a substitution into
  the definition's subgraph, or a copy of it (piece 8).
- **Whether the tree as an editor is right** (piece 7). Judged once the read-only
  tree exists.
- **Where a joint's mate frame comes from when nothing is published**: a picked
  face is convenient and brings topological naming back into the assembly. It may
  be enough to allow it but mark it, the way an unpublished dependency is shown
  on import.
