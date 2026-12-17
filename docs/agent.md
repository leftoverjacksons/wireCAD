# Designing by command

How a Claude session builds a wireCAD design for the owner, who watches it
appear in wireCAD as it is built. Read this before doing it.

## How it fits together

- `npm run -s wirecad -- <command>` runs the real kernel headless. The design
  being worked on is `.wirecad/design.json` under the directory it runs in, so
  every command is its own process and nothing else carries over.
- Every change prints the design as it now is: each body with its volume,
  extent, faces and edges, and every node in error. Read it after each step.
- `look` draws it as wireCAD does (the same viewport, in headless Chromium)
  from four directions into `.wirecad/look.png`. Read that file to see it.
  It takes about ten seconds, so look after each feature, not each command.
- `publish` commits the design to the owner's design library (a GitHub
  repository of theirs) with `git push`. A wireCAD tab that has that design
  open checks the library every four seconds and loads a new version in
  place, keeping the camera. It never replaces changes the owner has not
  saved; it says a newer version is waiting instead.

So: publish after each meaningful step, with `-m` saying what the step did.
Those messages are the version history the owner sees.

## Setting up

1. Ask the owner which repository their library is (wireCAD shows it in the
   *Library* panel), unless they said.
2. In a cloud session, attach it first (`add_repo` with push access); the
   session reaches only repositories attached to it. Then
   `npm run -s wirecad -- library <owner/repo>`.
3. To continue a design: `pull <name>`. For a new one: `new`, build, then
   `publish <Folder/Name>` the first time; the folder is optional.
4. Tell the owner to open that design in wireCAD, once it has been published,
   to watch the rest.

## Commands

`npm run -s wirecad -- help` lists them. The ones that matter:

| | |
|---|---|
| `types [type…]` | every node type, with its inputs (type, default, choices) and outputs |
| `add <type> key=value… --id ID --label NAME` | values are JSON, or bare text for strings |
| `set <node> key=value…` | change inputs |
| `hide <node…>` | turn a node's eye off: a construction plane is otherwise drawn across the part, in wireCAD and in pictures |
| `connect <node/port> <node/port>` | a bare node means its first port |
| `use <value> <node/port>` | a parameter's or expression's value into an input, through an avatar made beside it |
| `group <name> <node\|group…> [--id ID] [--rolled]` | gather nodes under a name; avatars that feed only them come along. `roll` / `unroll` a group later; `ungroup` it and group again to add a node |
| `faces <node>` / `edges <node>` | a body's faces and edges, with the references features take |
| `show` | the whole design |
| `look [view…]` | a picture: iso, front, top, right, or the views named (iso rear front back left right top bottom) |
| `look --at x,y,z --size mm [view…]` | a detail: each view framed on a cube of that size about the point |
| `look --section x=47 [view…]` | a section: cut by the plane, solids hatched where cut; `x<47` / `x>47` keep that side |
| `publish [-m message]` | the next version |

Give nodes short ids and labels. A label is what the body is called in
wireCAD's Structure panel.

## Building

- **Sketches.** `sketch.rectangle` (width, height, corner at u, v),
  `sketch.circle` (radius, centre at u, v), `sketch.polygon` (points). Their
  `plane` input defaults to XY; connect `plane.xz`, `plane.yz`, a
  `plane.offset` or a `face.plane` to draw elsewhere. u and v are the plane's
  own axes.
- **Solids.** `solid.extrude` (profile, distance; negative goes the other
  way), `solid.revolve` (profile, axis, angle). Both take an `operation`
  (`New body`, `Join`, `Cut`, `Intersect`) with a `target` body, which is how
  a hole is cut or a boss added without a separate node.
- **Combining.** `solid.union`, `solid.cut`, `solid.intersect` take `base` and
  `tool`; for more tools `set <node> count=N` first, then connect `tool2`,
  `tool3`, … Identical tools are better made with a pattern (below).
- **Repeating.** `solid.pattern` repeats a `body` on a grid: `xCount` ×
  `yCount` copies, `xSpacing` and `ySpacing` apart (negative goes the other
  way), along the axes of its `plane` (XY unless one is connected).
  `solid.circularpattern` turns `count` copies about an `axis` (`Z axis`,
  `X axis`, `Y axis`, or `Plane normal`: square to a connected `plane`
  through its origin, which for a `face.plane` is the middle of the face)
  through `angle` degrees: 360 shares the turn out evenly, less puts a copy
  at each end. The body itself is the first copy. Both take `operation` and
  `target` as an extrude does, so one pin and one pattern cut four holes in a `plate`:

  ```
  add sketch.circle radius=5 u=10 v=10 --id hc
  add solid.extrude distance=10 --id pin
  connect hc pin/profile
  add solid.pattern xCount=2 xSpacing=60 yCount=2 ySpacing=40 operation=Cut --id holes
  connect pin holes/body
  connect plate holes/target
  ```

  Use a pattern wherever the same feature appears more than once: the
  spacing is then one number the owner can change. A circular pattern turns
  its copies, so re-read `faces` / `edges` for features added after it on
  the same body.
- **Modifying.** `solid.fillet` / `solid.chamfer` take `edges`: each edge's
  `ref` as `edges` prints it, concatenated. On a named body a `ref` starts
  with the edge's name, and the edge is then found by that name, wherever
  upstream changes move it.
  `solid.shell` takes `thickness` and the face to open as `nx ny nz rank`
  (the face's `byDirection` from `faces`). `solid.move`, `solid.mirror`,
  `solid.split` as their types say.
- **Parameters, then expressions.** Declare the numbers the owner is likely
  to vary first, as labelled `math.number` nodes
  (`add math.number value=2 --label "Wall"`). Drive a feature from them
  through a `math.expression`, never through chains of Add and Multiply:
  `add math.expression formula="width + 2*wall" --id outer_w`, then
  `connect outer_w rect/width`. A parameter is named in a formula by its
  label in lower case with `_` for anything else (*Lid clearance* is
  `lid_clearance`). Each name a parameter answers to is linked by itself,
  through an avatar placed beside the expression, so no wire is made by
  hand; a name with no parameter leaves an open port to `connect` any
  number into. The formula takes `+ - * / ^`, brackets, `min max abs sqrt
  round floor ceil`, trigonometry in degrees and `pi`. `rename` on a
  parameter rewrites every formula that uses it, and is refused if two
  parameters would share a name.

### Parameters, geometry and groups

The first parametric tray had 12 parameters, 16 expressions and 83 nodes in
one tangle; the same part built by these rules (v8 in the owner's library) has
6 parameters and 10 expressions in four groups, two of them rolled up, and
flexes the same way.

1. **A number is a parameter only if someone will change it between prints
   or variants, or two features must stay equal.** Everything else is a
   plain number in the feature, or a literal inside a formula
   (`wall + 4`). A skirt, a lip and a floor that are all "a wall" are the
   Wall parameter, not three.
2. **Let geometry carry relations; keep arithmetic for intent.** Shell a
   rounded block rather than cutting pockets and filleting them: its inside
   corners come out concentric with no formula. Sketch on a `face.plane`,
   offset from a face, `solid.move` a finished body. An expression should
   read as design intent (`corner_radius + lid_clearance + wall`), not as a
   coordinate. Seven of the first tray's expressions only placed things.
3. **One named expression per derived quantity, read by name.** Label it
   (`--label "Tray width"`) and it is a derived value: another formula reads
   it as `tray_width`, linked like a parameter, and a feature takes it with
   `use tray_w tray_s/width`, through an avatar beside the input. It is
   worked out once and never written out again.
4. **Group the numbers apart from the parts, and roll up what the owner is
   not working on.** `group Parameters … --rolled` (the sidebar has their
   sliders) and `group Derived … --rolled` beside it, holding every
   expression; then a group per part holding only its features and the
   avatars `use` made for them. An avatar shows its value, so a part reads
   without opening Derived. A group must be convex: no wire may leave it and
   come back in, so it takes every node wired between two of its members.
   Avatar links are not wires a box shows. wireCAD lays the number groups in
   a row along the top and the parts under them; `group` lays each part out
   below the ones grouped before it, so group the parts in the order they
   were made.

Faces and edges are found again by position and direction after the model
upstream changes, so take references from `faces` / `edges` on the body as
it is when the feature is added, and re-read them if an earlier change moves
that geometry.

`faces` also prints each face's `names` and `edges` each edge's `name`: where
it came from, such as `side(body,rect:top)` for the face an extrude swept
from a rectangle's top edge, and `{a|b}` for the edge between faces a and b
(`docs/naming.md`). They stay put when dimensions change, so they say which
face a reference was meant for. Fillet and Chamfer find their edges by name
(the `ref` carries it); faces are still found by place.
Bodies from operations that do not name yet print empty names.

## Checking

- After each step, compare what printed with what was meant: volume against
  the arithmetic (a 60 × 40 × 10 plate with two Ø10 through holes is
  24000 − 2·785.398 = 22429.204 mm³), extent against the intended size, face
  and edge counts against what the shape should have.
- Then look. The numbers say how much; the picture says where. A hole on the
  wrong face, a boss on the wrong side, a fillet on the wrong edges all
  measure plausibly and look wrong. Check each view against its label: the
  front view looks along +Y, so X runs right and Z up.
- A whole-model picture shows only outer surfaces, at a scale where a small
  feature is a few pixels: a 1 mm fillet on a 94 mm part is two. For those:
  - `look --at x,y,z --size mm` frames a cube of that size about a point in
    every view asked for, so a fillet or chamfer can be seen to be there and
    on the right edges. Take the point from `edges` / `faces` or the extent;
    a size a few times the feature shows it with its surroundings.
  - `look --section y=29` cuts the model by a plane square to an axis and
    hatches each solid where it is cut, so a hole through a plate, a pocket's
    floor or a shell's wall shows its depth and thickness. `y=29` takes away,
    in each view, the side the camera is on (the positive side for a view
    along the plane); `y<29` or `y>29` keeps that side in every view. Without
    named views it draws iso, rear and the two views square to the cut.
    Cut through the middle of the feature, not on one of its faces: a plane
    lying in a face leaves it to rounding whether face or hatching is drawn.
  - The two combine: `look --section x=47 --at 47,20,5 --size 12 right`.
  Each tile's label says what was framed and what was kept.

  The plate above, its holes centred at (15, 20) and (45, 20), measures
  right, but the volume cannot say the holes go all the way through rather
  than nearly. `look --section y=20 iso front` cuts through both centres:

  ![The plate cut at y = 20: hatching where it is cut, both holes open through its full 10 mm](look-section.png)

  The front view is the check: hatching from x = 0 to 10, 20 to 40 and 50
  to 60, the full 10 mm high, and the far halves of the holes between, open
  from top to bottom. A blind hole would show hatching across its foot.

  A detail measures. `look --at 15,20,5 --size 14 --section y=20 iso front`
  frames a 14 mm cube about the first hole's centre, cut through it:

  ![A 14 mm detail about the first hole, cut at y = 20: the hole's wall between hatched plate, filling the same share of the tile across as the plate does top to bottom](look-detail.png)

  A tile's height is the cube's projected height plus 5%: here 14.7 mm over
  480 pixels, 32.7 pixels a millimetre. The plate's 10 mm is 326 pixels top
  to bottom and the hole's 10 mm the same across, centred: a Ø8 hole would
  be 261. Square views are the ones to measure in; an oblique view's height
  is the cube's silhouette, not its side.
- A node in error prints `ERROR`. The kernel does not always error when it
  fails: a feature that did nothing usually shows as an unchanged volume.
- Do not publish a step that is in error; fix it first, or the owner watches
  a broken model.
- `.wirecad/` is ignored by git; never commit it to the wireCAD repository.

## What it cannot do yet

- The library's picture of a design is the last `look`'s isometric view of
  the whole model, uncut whatever `--at` or `--section` asked for,
  published only if nothing has changed since; otherwise the version has no
  picture until the owner saves it from wireCAD, rather than one of an
  earlier shape. So `look` last, then `publish`.
- `look` needs Chromium and Playwright, which a cloud session has. Set
  `CHROMIUM_PATH` if Playwright's own browser is not installed.
- Drawing a constrained sketch (`sketch.constrained`) by hand is possible
  (points, entities, constraints, dims as its type lists) but unforgiving;
  prefer the simple sketches.
