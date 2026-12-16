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
| `faces <node>` / `edges <node>` | a body's faces and edges, with the references features take |
| `show` | the whole design |
| `look [view…]` | a picture: iso, front, top, right, or the views named (iso rear front back left right top bottom) |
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
- **Modifying.** `solid.fillet` / `solid.chamfer` take `edges`: a flat list
  of the seven numbers `edges` prints as each edge's `ref`, concatenated.
  `solid.shell` takes `thickness` and the face to open as `nx ny nz rank`
  (the face's `byDirection` from `faces`). `solid.move`, `solid.mirror`,
  `solid.split` as their types say.
- **Parameters.** A `math.number` wired into an input makes a dimension the
  owner can change later in one place. Use one for anything they are likely
  to vary.

Faces and edges are found again by position and direction after the model
upstream changes, so take references from `faces` / `edges` on the body as
it is when the feature is added, and re-read them if an earlier change moves
that geometry.

## Checking

- After each step, compare what printed with what was meant: volume against
  the arithmetic (a 60 × 40 × 10 plate with two Ø10 through holes is
  24000 − 2·785.398 = 22429.204 mm³), extent against the intended size, face
  and edge counts against what the shape should have.
- Then look. The numbers say how much; the picture says where. A hole on the
  wrong face, a boss on the wrong side, a fillet on the wrong edges all
  measure plausibly and look wrong. Check each view against its label: the
  front view looks along +Y, so X runs right and Z up.
- Pictures show only outer surfaces: a hole through a plate is invisible from
  the front. Look from where the feature can be seen, name views to choose
  them (`look top rear`), or split a copy to see inside.
- A node in error prints `ERROR`. The kernel does not always error when it
  fails: a feature that did nothing usually shows as an unchanged volume.
- Do not publish a step that is in error; fix it first, or the owner watches
  a broken model.
- `.wirecad/` is ignored by git; never commit it to the wireCAD repository.

## What it cannot do yet

- The library's picture of a design is the last `look`'s isometric view,
  published only if nothing has changed since; otherwise the version has no
  picture until the owner saves it from wireCAD, rather than one of an
  earlier shape. So `look` last, then `publish`.
- `look` needs Chromium and Playwright, which a cloud session has. Set
  `CHROMIUM_PATH` if Playwright's own browser is not installed.
- Drawing a constrained sketch (`sketch.constrained`) by hand is possible
  (points, entities, constraints, dims as its type lists) but unforgiving;
  prefer the simple sketches.
