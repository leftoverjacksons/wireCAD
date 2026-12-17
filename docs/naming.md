# Naming faces and edges by where they came from

Notes on a piece of work that spans many changes: replacing the geometric
references that features use to find a face or an edge with names taken from
the model's history. Like `product-structure.md`, it is written before any code
so that the code can be held to it. Nothing of the naming is built yet; what is known
about the kernel was measured, and says so.

The aim, as the owner put it: rotate freely, and keep the parametrics intact.

## What is wrong now

A feature that acts on part of a body stores a description of that part and
finds it again on every evaluation:

| Reference | Stored as | Used by |
|---|---|---|
| A planar face | normal, and rank among faces facing that way (`face.ts`) | Face Plane, Shell's openings, the faces the agent lists |
| Any face | centroid as a fraction of the bounding box, and area (`faceref.ts`) | Copy Face, Defeature |
| An edge | midpoint as a fraction of the bounding box, direction, length (`edges.ts`) | Fillet, Chamfer, a sketch's references to the body |

All three name a thing by where it is. That fails in four ways:

1. **Rotation.** Normals, directions and bounding-box fractions all change when
   the body turns. `solid.move` is translation only because of this
   (`editing-the-chain.md`, *Moving a body*).
2. **Rank shifts.** A boss added above the top face makes it the second face
   facing up; a Face Plane at rank 0 moves to the boss without complaint.
3. **Fractions drift.** A feature that grows changes the bounding box, and a
   face or edge elsewhere moves within it. Matching takes the nearest candidate
   within 0.2 of the box, so the wrong one is taken when the right one has gone
   and another is near.
4. **Nothing says so.** In every case above the reference resolves, to the
   wrong thing. A dependent feature that attaches to the wrong face is worse
   than one that fails, because a design can be built on it before anyone
   notices.

These are not tuning problems. No tolerance fixes a description that does not
identify what was meant.

## The principle

A face is named by the operation that made it and what it was made from: "the
side of extrude `ext1` swept from line 7 of sketch `s1`", "the rounding fillet
`f2` made from the edge between those two faces". An edge or a vertex is named
by the faces that meet at it. Geometry is never consulted to name anything.

So a name depends on the graph and not on its numbers. Change a dimension, turn
the body, move it about: the names are the same, because the history that
produced them is the same. They change only when the history changes what
exists — a line deleted from the sketch, a cut that removes a face entirely —
and then the reference fails with a reason, rather than finding something else.

Onshape works this way, on Parasolid, and FreeCAD 1.0 does on OCCT. Neither got
it from the kernel: both read the history each operation reports and compose
names from it. That is what is proposed here.

## What the kernel reports

The history comes from three questions OCCT answers for most operations, about
each face, edge and vertex of the input: what it became (`Modified`), what new
elements grew from it (`Generated`), and whether it is gone (`IsDeleted`).
Whether this build answers them was measured on the real kernel
(opencascade.js 1.1.1), and every row below is now a kernel test in
`src/geometry/history.kernel.test.ts`:

| Operation | Measured |
|---|---|
| `BRepAlgoAPI_Fuse`, `_Cut` | `Modified`, `Generated`, `IsDeleted` bound. A trimmed face reports its image; an untouched one reports none and is in the result as itself |
| `BRepBuilderAPI_Transform` (a rotation) | each face reports one image. Followed through a later Cut, the image was traced again |
| `BRepPrimAPI_MakePrism` | `Generated(edge)` gives the side face, `Generated(vertex)` the side edge; `FirstShape` and `LastShape` give the caps |
| `BRepPrimAPI_MakeRevol` | `Generated(edge)` gives the side face; `FirstShape` and `LastShape` the caps of a partial turn |
| `BRepFilletAPI_MakeFillet` | `Generated(edge)` gives the rounding; `Generated(vertex)` the corner blend where three meet; `Modified(face)` the trimmed face |
| `BRepOffsetAPI_MakeThickSolid` | `Generated(face)` gives the inner offset of each kept face, which stays in the result as itself. The opened face is not deleted: its `Modified` image is the rim left of it |
| `BRepAlgoAPI_Splitter` | a side face cut by a slab reported its three pieces |
| `BRepBuilderAPI_Sewing` | a sewn face's image is in the result |
| `BRepAlgoAPI_Defeaturing` | the removed face reports `IsDeleted`; the face healed over the gap reports its image |
| `TopoDS_Shape.HashCode` | bound |
| `ShapeUpgrade_UnifySameDomain` | **no history bound** |
| `TopExp.MapShapesAndAncestors` | **the map it fills is not constructible** |

For the extrusion, the revolution and the fillet, the tests also check that the
history accounts for *every* face of the result: nothing comes out unnamed.

So the history needed is there for every operation wireCAD uses but one. The
gaps, and what to do about them, are in *What the kernel does not report*.

One trap for whoever writes the naming layer: `TopExp_Explorer` visits a shared
edge once for every face it bounds, so a cube's twelve edges come back as
twenty-four and its eight vertices as forty-eight. Anything that counts or
names elements has to take each once.

## Names

### Faces

A face is born in one of a few ways, and its name says which:

| Born | Name |
|---|---|
| Extrude or revolve, the side swept by a profile edge | `side(ext1, ‹edge›)` |
| Extrude or revolve, the end caps | `start(ext1, ‹region›)`, `end(ext1, ‹region›)` |
| Fillet or chamfer, from an edge | `blend(f2, ‹edge›)` |
| Fillet, at a corner where blends meet | `corner(f2, ‹vertex›)` |
| Shell, Thicken, Offset Surface, offset from a face | `offset(sh1, ‹face›)` |
| Shell or Thicken, the wall swept from a boundary edge | `wall(sh1, ‹edge›)` |
| Split by a plane, the cut | `cut(sp1)` — the plane's face, which then splits like any other |

Here `‹edge›` is the name of the edge it came from, `‹face›` of the face. A
profile's edges are named by the sketch: `s1:7` is sketch `s1`'s entity 7. A
region of a profile is named by the lowest entity id on its outer loop, which
stays the same while that line exists.

Everything else **keeps** its name. A face trimmed by a cut, moved, rotated,
mirrored into place, or sewn is the same face, and a feature pointing at it
still means it. That is the common case, and why most of a design's names are
short: the history adds to a name only where something is made.

Two qualifiers mark copies, so the original and its copy do not share a name:
`@pat1[2,0]` for a pattern's copy at that position on the grid, `@mir1` for a
mirror's image.

A face can end up with **several names** when faces are merged — the two
coplanar tops of a union become one face. It answers to all of them, so a
reference to either finds it. And **one name can cover several faces** when a
face is divided — a cut through the middle of a top face leaves two pieces,
both called the top. That is what *Telling pieces apart* is for.

### Edges and vertices are named by their faces

An edge is named by the two faces either side of it, in a fixed order:
`{top(ext1), side(ext1, s1:3)}`. A seam, where a cylinder meets itself, by its
face twice. A vertex by the set of faces meeting at it.

This makes faces the only thing with a history of its own, and it names the
edges a designer actually picks by what they are. The edge a bore leaves in a
face is `{that face, the bore's side}` — no boolean has to name it — and a
fillet on it is `blend(f2, {that face, the bore's side})`, which stays right
however the bore and the block are dimensioned, moved or turned.

When two faces meet along more than one edge — a slot through a wall meets
each side of it twice — the edges are told apart like pieces of a face.

### Telling pieces apart

When a name covers more than one face, the reference has to say which piece. In
order of preference:

1. **By neighbours.** Pieces of one face touch different faces: of the two
   halves of a top face divided by a slot, one touches the block's front, the
   other its back. When a piece is picked, the reference stores the fewest
   neighbour names that single it out, and resolution takes the piece that
   touches all of them. This survives rotation and resizing like any name.
2. **By position, flagged.** Where neighbours cannot tell the pieces apart,
   the reference falls back to the piece's place in the body, and says that it
   did. The node carries a warning, and the interface marks the reference as
   held by position, so the weaker reference is visible rather than discovered.

### Resolution

A reference resolves to exactly one element, or the node fails:

- **One match**: that element.
- **None**: an error that names what was lost and, where the history says, what
  removed it: *"The edge between Top and Bore is no longer on this body: Cut
  `cut2` removed Bore."* The interface offers to re-pick.
- **Several, and the reference cannot tell them apart**: an error saying how
  many, and offering to re-pick.

Nothing is ever taken because it is nearest.

## Where names live

**On the body.** `GeometryRef` gains the names of its faces, kept beside the
shape in the worker as `newFaces` is, and owned by the cache entry like the
shape. Edge and vertex names are worked out from the faces when asked for.

The names are derived from the inputs and from the node's own id, which an
evaluation otherwise never sees: the evaluator shares one result between
identical subgraphs, so two extrusions of one sketch by one distance would
share their faces' names. A node that names (`NodeDefinition.names`) is told
its id and has it in its hash; every other node still shares.

**On screen.** The worker sends each meshed face's and edge's name with the
mesh, so a click records a name directly. The interface no longer builds a
geometric reference from what it was clicked on (`faceRefOnSolid` and the
normal-and-rank pickers in `main.ts`).

**For the agent.** `wirecad faces` and `edges` print names, and `add`/`set`
take them, so a design built by command names what it means.

**In the document.** A reference is a node input, so it is plain data that
hashes, serialises and can be typed. It holds the name, the neighbours that
pick a piece where one is needed, and the geometric description it has today as
a hint. The hint is not used to resolve. It says where the lost element was, so
a broken reference can be shown and a replacement suggested, for the designer
to accept. The exact encoding is an open question below.

## Sketch entities need permanent ids

Today a sketch's entities are an array, and deleting one renumbers those after
it (`renumbered` in `src/sketch/model.ts`). A name built on an index would move
to another line when an earlier one is deleted — the same silent error, moved
into the sketch.

So every entity gets an id when it is drawn, never reused, from a counter the
sketch keeps. A sketch saved without ids takes its current indices as ids when
it is loaded, which names nothing differently from today.

As built (`Sketch.ids` and `nextId` in `src/sketch/model.ts`), the ids are a
list kept in step with the entities rather than a field on each, so the stored
entity rows are unchanged. Every entity is added through `addEntity` and
removed through `keepEntities`; saving refuses a sketch whose lists are out of
step. While each id is still its index, nothing is stored at all, so a sketch
that has never lost an entity saves exactly as before and its hash does not
change. The counter survives deleting every entity, so a freed id is not handed
out even then.

Editing tools decide
which piece keeps the id: a line trimmed in two keeps it on the piece that
still has the start point, and the new piece takes a new one. Points need no
ids, since vertices are named by faces.

The fixed sketches name their edges by construction: a rectangle's bottom,
right, top and left; a polygon's edges by the point each starts at; a circle's
one edge.

Building a profile keeps the link from each kernel edge back to the entity it
came from: a constrained sketch's profile carries `sketchEdges`, each edge with
its entity's id. The edge recorded is the one the wire builder put in the wire,
which can be a copy of the one it was given. It is the edge an extrusion of the
profile reports a side face for, which `src/nodes/sketch-edges.kernel.test.ts`
checks. Every entity is one edge today; if one ever becomes several, they are
numbered along the entity, which does not depend on the kernel. The fixed
sketches name their edges by what they are: a rectangle's `bottom`, `right`,
`top` and `left`, a circle's `rim`, a polygon's corners by index from 0, each
edge after the corner it starts at.

## Geometric queries stay, as a choice

Sometimes the intent really is geometric: "whatever face is on top". Normal and
rank say exactly that, and are kept as an explicit kind of reference, chosen in
the dialog or by the agent. Clicking a face makes a name; a query is something
you ask for.

## What the kernel does not report

**Merged faces.** `src/geometry/seams.ts` runs `ShapeUpgrade_UnifySameDomain`
after booleans to take out the seams, and this build binds none of its history.
Two remedies:

- In the rebuild of OCCT that is planned anyway, bind its `History()`. That is
  the real fix.
- Until then, recover the mapping on the spot. Every face it produces is a
  union of input faces lying on one surface, so an input face belongs to the
  output face that contains a point inside it. That is geometry, but local and
  exact: a containment test on one surface, not a nearest match across the
  body. The test shows it works with two kernel calls: `BRepExtrema_DistShapeShape`,
  to find the faces the point lies on, then `BRepClass_FaceClassifier` (`_4`:
  face, point, tolerance) to ask whether it is inside rather than on the boundary.
  Both are needed, because the classifier first projects the point onto the
  face's surface. Asked alone, it says the centre of a box's top is inside its
  bottom. The point has to lie strictly inside the input face. A centroid is
  inside the convex faces the test uses, but not inside every face; a point
  from the face's own triangulation is.

**Edge-to-face adjacency.** The map `TopExp.MapShapesAndAncestors` fills cannot
be constructed. The adjacency can be built instead by walking each face's edges
and grouping them by `HashCode`, confirming each pair with `IsSame`.

**A whole turn's flat faces.** `BRepPrimAPI_MakeRevol` turned all the way
round reports nothing generated from a profile edge square to its axis: the
edges that sweep a flat ring or a disc. A part turn reports them. The face is
in the body all the same, and it holds the edge it was swept from, since the
profile is where a whole turn starts and ends; `faceThrough` in `naming.ts`
names the one unnamed face the edge's midpoint lies inside. Pinned in
`history.kernel.test.ts`, which fails once a kernel reports them.

**Shell's opened face** is settled: it is reported as modified into the
ring-shaped rim that remains of it. The rim keeps the opened face's name, which
is what a designer would call it too.

**Operations wireCAD assembles itself.** Shell's modelled fallback and
Thicken (`thicken.ts`) build bodies from parts, so no kernel history describes
the result. They have to name what they make themselves.
They know what they made from what, so this is work, not a difficulty.

## Kernel independence

The naming layer reads, for each operation, what each input element became,
what grew from it, and what was removed — nothing else from the kernel. The
commercial kernels report equivalent tracking information. If wireCAD ever moves
to one, behind the kernel interface that is also planned, the names do not
change, and neither do the documents that store them.

OCCT has its own naming framework, `TNaming`, and it is in this build. It is not
proposed because it records names in an OCAF document of labels: a second
document model beside the graph, with its own persistence, which the evaluator
would have to keep in step. The history it reads is the same history read
here.

## Proof

Kernel tests, which run in seconds, carry most of it:

- **Every naming rule**: extrude, revolve, fillet, chamfer, shell, the
  booleans, split, mirror, pattern, thicken, stitch. Build, then look each name
  up and check it finds the face it should.
- **Rotation**: rotate a body mid-chain, then fillet an edge picked before the
  rotation. Same edge, same volume as filleting first and rotating after.
- **Parameter sweeps**: for the starter part and a test enclosure, sweep each
  dimension through its range, including values that change the topology.
  Every reference must resolve to an element with the same name, or fail with a
  reason. None may resolve by position without the warning.
- **The rank case**: add a boss above a top face that a Face Plane uses. The
  plane stays on the top face.
- **Pieces**: cut a slot across a face that a fillet uses, and check which
  piece the reference takes, by neighbours.
- **Old documents**: every saved document in the suites loads and evaluates
  to the same volumes as before.

Browser suites check only what needs one: that a click records a name, and that
a broken reference is shown and can be re-picked.

## Order of work

Each step is merged on its own, and nothing visible changes until step 4.

1. **Probe** the gaps above, and turn every probe in *What the kernel reports*
   into a kernel test, so a rebuilt kernel that loses a binding says so.
   *Done: `src/geometry/history.kernel.test.ts`.*
2. **Sketch ids.** Permanent entity ids, the load-time migration, and the edge
   back to its entity through profile building. *Done.*
3. **Names on bodies.** The naming layer, and names carried through extrude,
   revolve, the booleans, move and seams. `wirecad faces` and `edges` print
   them. Nothing reads them yet. *Done: `src/geometry/naming.ts`, proved in
   `naming.kernel.test.ts`. A body from any other operation carries no names,
   and nor does what is built from it, until step 5; an extrude's or a
   combine's target without names leaves its faces unnamed in the result.*
4. **References by name.** Face Plane, Fillet, Chamfer, Shell, Copy Face,
   Defeature and a sketch's references store names, with the geometric hint.
   Old documents upgrade by resolving their geometric references once,
   recording the name of what they find, and asking where that is ambiguous.
   *Edges done: Fillet, Chamfer and Edge Selection. A click on an edge of a
   named body stores `{a|b}` and then the seven numbers it always stored,
   which now only choose among edges sharing the name (`matchEdgeRef` in
   `src/nodes/edges.ts`); a face answers to any of its names, so one that
   gains a name in a merge still does. On a body without names, and for a
   reference without one, the numbers find the edge as before, so old
   documents are unchanged until they are upgraded. The mesh carries the
   names (`nameMesh`), so the interface and the evaluator match by one rule.
   Faces, a sketch's references and the upgrade are still to do.*
5. **The rest of the operations**: fillet and chamfer faces, shell, mirror,
   pattern, split, thicken, stitch, offset surface.
6. **Rotation.** `solid.move` gains rotation, refused while anything after it
   still uses a geometric reference.
7. **Geometric matching becomes a query**, chosen and no longer the default,
   and `CLAUDE.md`'s note on topological naming is rewritten.

## Open questions

- **How a reference is encoded** in a node input: nested lists, or a string in
  a small grammar. A string is easier for the agent to type and read; a list is
  easier to hash and to validate.
- **How long names get.** A rounding of an edge between two roundings nests
  three names. Probably harmless; if not, names can be interned per evaluation
  and stored as short ids.
- **Several profiles in one extrude.** Caps are named by region; check that two
  regions of one sketch cannot share a lowest entity id on their outer loops.
  An inner loop shared by both is the case to try.
- **Repairing a broken reference.** How much the interface should offer: the
  hint's location drawn, candidates suggested, one click to accept.
