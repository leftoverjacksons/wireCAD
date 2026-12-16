# wireCAD

A parametric CAD experiment: the feature history is a node-and-wire graph, and
the graph and the CAD interface are two views of one document. Build with the
toolbar and the wire diagram records what you did; rewire the diagram and the
model follows.

## Running it

Requires Node 22 (or 20.19+). The first install downloads the OpenCASCADE
kernel, which is a 66 MB WebAssembly build, so expect it to take a minute.

```sh
npm install
npm run dev
```

Then open the URL Vite prints (by default <http://localhost:5173>).

Or use the hosted copy: every push to `main` is built and published to GitHub
Pages by `.github/workflows/pages.yml`, at
<https://leftoverjacksons.github.io/wireCAD/>. It is built with a relative base
path, because a project site is served from `/wireCAD/` rather than the root.

The kernel compiles in the browser on first load — the sidebar reports when it
is ready, typically around two seconds.

## Using it

- **The viewport is orthographic**, as a CAD viewport should be: parallel edges
  stay parallel, a length measures the same wherever it sits, and nothing is
  foreshortened by being further from the eye. The view it opens on is a true
  isometric — from the near-right-top octant with Z up, which draws the three
  axes 120° apart and foreshortens each of them equally.
- **Shading** — bodies are lit by a soft studio environment as well as the
  lights, and darkened by ambient occlusion where one surface shades another,
  so a boss reads as standing on its face and a pocket as sunk into it. The
  occlusion is left off while the view or the model moves, so moving costs
  what it always did, and is worked out once and faded in when they settle.
  Edges, sketches, ghosts and handles are drawn over the shading untouched,
  so their colours keep their meaning.
- **Edges** — the cube button beside the SpaceMouse's turns the bodies' edges
  off and on, for looking at the shape rather than the topology. The choice is
  remembered. Edges come back by themselves while a fillet or chamfer is
  picking them, and a ghost's or a picked edge always shows.
- **Path tracing** — the button with the ray on it traces the bodies, rather
  than shading them, whenever the view has been still for a moment: real
  shadows, light bounced from one face onto the next, and occlusion that is
  not an estimate. It fades in over the rasterised picture as its samples
  accumulate, is smoothed by an edge-preserving filter, and stops at 128
  samples a pixel so a view left alone does not keep the GPU busy. Any
  movement drops back to the rasteriser at once. Edges, sketches and every
  other overlay are drawn over the traced image as they are over the
  rasterised one. It is on by default except where WebGL is emulated on the
  CPU, where a sample takes most of a second; the tracer is only downloaded
  the first time it is turned on. After the GPU loses its context, the
  shading comes back as it was but tracing stays off until a reload.
  Experimental: with `?reuse=1` in the address, tracing carries on while the
  view moves and each pixel keeps its samples while its surface stays in
  view (`docs/temporal-reuse.md`). Moving then costs one traced sample a
  frame.
- **A SpaceMouse** — the puck-shaped button at the end of the toolbar
  connects a 3Dconnexion SpaceMouse through WebHID, so it works in Chrome and
  Edge with no driver; the browser asks once which device, and remembers. The
  model follows the cap: push it sideways or lift it and the model goes that
  way, push it away and the view zooms out, twist or tip it and the model turns
  as a turntable, the same way the mouse orbits. The cap's roll is unused, so
  up stays up. While sketching it pans and zooms but does not turn the view off
  the plane. The two buttons every model has go to the isometric view and fit
  the model. Clicking the lit button sets the speed and inverts any of pan,
  zoom and rotation, for a device that disagrees about which way is which. On
  Linux the browser cannot open the device without a udev rule giving the user
  access to its `hidraw` node, and where 3Dconnexion's own driver holds the
  device exclusively the browser gets nothing from it. With 3Dconnexion's
  driver installed, pushing the cap also makes the driver send scroll-wheel
  events of its own, which would zoom the view a second time, in steps. While a
  SpaceMouse is connected, a wheel event over the view or the node editor is
  held for 80 ms and dropped if the cap moved within a quarter of a second
  either side of it — the driver's first event of a push can arrive before the
  report that shows the cap moving. *Record input* in the button's menu saves
  ten seconds of raw reports, wheel and key events and the zoom per frame, for
  a fault that only shows on someone else's hardware.
- **The origin planes** — the three planes through the origin are drawn as
  translucent squares and can be clicked like anything else. A model has to
  start somewhere, and before there is a face to sketch on the only somewheres
  are these; drawing them is what makes them a thing you point at rather than a
  thing you have to know to make from a menu. Clicking one means that plane: the
  document gains an `XY Plane` node unless it already has one, and that node
  becomes the selection — so it feeds a dialog waiting for a plane, exactly as
  clicking a face does. A body in front of a square takes the click instead, so
  a plane running through a solid does not swallow every click on it, and the
  squares go away while a sketch has the view. They scale with what is in the
  scene, because a square fixed in millimetres is either lost inside a large
  model or swamps a small one.
- **A plane between two** — *Mid Plane* takes two faces or planes and makes
  the plane that mirrors the first onto the second: halfway between two
  opposite faces of a block, and the plane of symmetry of a wedge's two
  sloping faces rather than the bisector square to it. Two planes facing the
  same way, which no mirror takes one onto the other, get the plane halfway
  between them. It is what a symmetric part is mirrored about.
- **Mirroring** — *Mirror* reflects a body, solid or surface, or faces clicked
  off a solid, in a plane or a flat face. **New body** puts the image beside
  what it mirrors, which stays; **Join** makes the two one — a solid fused with
  its image, the seam along the plane taken out, or a surface sewn to its own,
  closing into a solid where they close. The selected body is taken when the
  dialog opens; to mirror faces instead, press *pick* on *Faces* and click
  them, and each is copied off by a Copy Face node in front of the Mirror.
- **Offsetting a plane** — *Offset Plane* draws the plane it will make while
  the dialog is open, where it will be, and puts an arrow on the plane it is
  offset from, along that plane's normal: drag it and the distance follows, and
  the drawn plane with it. Pick a face of a body instead of a plane node and
  the offset stands out from that face.
- **Every plane is drawn.** A plane the design makes — an offset plane, or one
  offset from that — is drawn for good, as the origin three are, spread across
  the bodies so it can be seen where it would cut them, and is clicked like
  them wherever a plane is asked for. Over a body it takes the click only
  while a dialog is waiting for a plane; otherwise the body does, and the plane
  is clicked where it reaches past the bodies. A face's plane is not drawn:
  the face stands for it, and clicking the face gives the same plane.
- **A profile is clicked.** While a dialog waits for a profile — Extrude,
  Extrude Surface — every sketch it could take is on screen, one already
  extruded drawn faintly where it was, and sketches come before anything in
  front of them: a click on a region or near a line takes that sketch. A curve
  that closes nothing has no region, and is clicked by its lines.
- **Selecting a plane shows it.** A plane node makes no geometry — its whole
  content is a place in space — so selecting one lights the square drawn for
  it; a plane with no square of its own, a face's, gets one where it is. Where a body hides it,
  it is still drawn, faintly and with a dashed edge, as a drawing shows a
  hidden line: a plane made to split a body usually runs through it. A dialog
  given a plane — Split Body's — shows it the same way while it is open.
- **Icons that show what they do** — every toolbar feature is drawn as what it
  makes, and hovering one plays a few seconds of it happening: a profile
  rising into a block, a sharp edge rounding over, a box hollowing out, a tool
  sliding into a body. The icon at rest is the result, because that is what has
  to be recognised at a glance; the motion is for whoever does not yet know
  what "fillet" or "shell" means. They are SVG drawn through one isometric
  projection in `src/ui/icons.ts`, with their motion declared inside each
  drawing, and they stay still for anyone whose system asks for less motion.
  The sketch panel's tools and relations have them too, drawn flat because a
  sketch is seen straight on: Line draws a chain, Dimension brings a length out
  beside its edge, Horizontal swings a line level. Each relation ends on the
  mark the sketch draws for that rule, so the icon also teaches what the bar,
  ∥, ⊥, =, diamond, ring and triangle mean when they turn up on a drawing.
- **Toolbar** — the **Solid** tab's groups are *Create* (Create Sketch, Edit
  Sketch, Extrude, Revolve), *Modify* (Fillet, Chamfer, Shell, Move, Split Body,
  Mirror), *Combine* (Cut, Union, Intersect) and *Construct* (XY/XZ/YZ datum
  planes, Offset Plane, Mid Plane). The **Surface** tab holds *Extrude Surface* — the same Extrude,
  starting from a surface instead of deciding, so a closed outline becomes an
  open tube — *Revolve Surface*, *Offset Surface*, *Thicken* and *Stitch*. Each
  button opens a dialog. A sketch comes first because it is what an extrude is
  made from, and drawing a rectangle or a circle is done in one. The older
  ready-made Rectangle and Circle profile nodes — the starter model is built
  from two — have no button any more, but still reopen in their dialog from
  their menu's *Edit*.
- **The Sketch tab** — is only there while a sketch is. Starting or reopening
  one puts it at the front of the toolbar and opens it, holding everything for
  drawing: *Draw* (Select, Line, Rectangle, Circle, Arc, Spline, Point, Dimension),
  *Constrain* (the nine relations) and *Edit* (Delete), with **Finish Sketch**
  beside the tab where it can be reached from any tab. Finishing takes the tab
  away and goes back to the one that was open before. The small panel over the
  view keeps what is about this sketch in particular: how constrained it is,
  what the tool in hand is asking for, and its list of rules.
  Operands are chosen by clicking a body or sketch in the 3D view, by clicking a
  node in the graph, or from the dropdown. Selecting something before pressing a
  button pre-fills the first operand.
- **Clicking a node** — selecting a node in the graph puts what it made back on
  screen, in violet, until something else is selected. A fillet or a chamfer
  shows only the faces it added — the rounding itself, picked out on the model
  when the model is still its result, and standing alone when something later
  has replaced it. Everything else shows its whole result at about a third
  opacity.
  A profile that was extruded, a body that was bored, a fillet that was shelled:
  each is still there in the model's history but none of them is on screen any
  more, so clicking the node is the way to ask what it is responsible for. A
  node that holds no geometry but points at some — a set of picked edges — lights
  up what it points at instead.
- **Live preview** — a feature dialog builds what it describes as soon as it has
  what it needs, and keeps it up to date as you type, pick or choose. Create
  keeps what is on screen; Cancel takes it back out and leaves nothing behind,
  not even an undo step. A fillet appears as the edges are picked, an extrude as
  the distance is typed. When what is described cannot be built — a profile
  across its axis, a join with nothing to join — the dialog says why, in red,
  under its fields.
- **Dragging a distance** — a preview comes with an arrow along whatever
  direction its number runs: an extrude travels along its profile's normal, a
  fillet or chamfer grows outward from the edge it rounds, a shell thickens
  inward from the face it opens. Pull it and the number follows, in tenths of a
  millimetre, and the body follows the number.
- **Picking several edges** — a fillet's preview replaces the body the edges are
  being picked from, so that body stays in the view as its edges alone: still
  there to pick, not there to look at. Edge picking stays on it until the dialog
  is done, so a second edge lands where you meant it rather than on the preview.
- **Extrude** — one node makes bodies and takes them away. *Operation* says what
  it does to the body wired into *Target*: **New body**, **Join**, **Cut** or
  **Intersect** — or **New surface**, which sweeps the sketch's curves into a
  sheet rather than filling its outlines into a solid. A bore is the same node as the block it goes through, pointed at
  it, so the starter model is four nodes rather than a block, a plug and a
  boolean. The *Combine* buttons are still there for putting bodies that
  already exist together: a base and any number of tools, clicked one after
  another, so three bosses unioned onto a plate are one Union. The node keeps
  one free *Tool* slot beside the last one wired.
- **Revolve** — turns a sketch about an axis, all the way round (360°) or by
  any angle either way. The axis is a straight line drawn in the sketch that
  closes nothing — the centre line beside a half-section — or the world's X, Y
  or Z axis through the origin; a line used as the axis is not itself turned.
  *Operation* is Extrude's: **New body**, **Join**, **Cut**, **Intersect**, or
  **New surface**, which turns the sketch's curves into a sheet (an arc
  becomes a dome, a line a tube). Refused, each with the reason: a profile
  reaching across its axis, which would turn through itself (touching it is
  fine); an axis not lying along the sketch's plane; and a sketch with two
  lines, either of which could be the axis.
- **What an extrude does, by default** — the dialog works it out from what the
  extrusion would meet. One that runs into a body cuts it; one standing on a
  body's face and reaching away from it joins it; one that meets nothing is a
  new body. The body is put in *Target* for you, preferring the one the sketch
  was drawn on, and both fields say *(auto)* while they are being chosen for
  you, with the reason underneath. Drag the distance through the face and the
  join turns into a cut. Set either field by hand and it stays as you set it;
  the other still follows the geometry. Reopening an extrude never changes
  either.
- **Planes** — sketches sit on a plane rather than at a world Z offset, and an
  extrude follows its profile's normal. A rectangle drawn on the XZ plane
  extrudes along −Y. Sketch dimensions are in the plane's own U/V axes.
- **Sketching on a face** — start a sketch, then click a flat face of a solid in
  the 3D view. That creates a `Face Plane` node holding the reference, and the
  sketch rides the face when the model changes underneath it.
- **Sketching** — *Create Sketch* asks for a plane or a face, aligns the camera
  to it, dims everything else and opens a session, with its tools in the Sketch
  tab. It stays open until you press *Finish Sketch*: draw as many things as you like, constrain and dimension them as you
  go, in any order. The tools are Line, Rectangle, Circle, Arc, Spline and Point, with
  Select for picking what is already there. An arc is three clicks: where it
  starts, where it ends, and a point it bends through, which decides which way
  round it goes; its ends join lines already drawn, so a line and an arc over
  it close a half disc, and arcs and lines together close a slot or any
  rounded outline. An arc can be dimensioned for its radius and made
  concentric with a circle, another arc, or the rim of a bore. A spline is
  clicked point by point and passes through every one; Enter or Escape ends
  it, and clicking its first point again closes it into an outline of its own.
  Its ends join lines and arcs as theirs do, and dragging one of its points
  reshapes it. Picked with a line or an arc it shares an end with, **Tangent**
  holds that end: the spline leaves it along the line, or on round the arc,
  so the two run into each other without a corner. Each held end has a
  weight, 1 to start with, typed in the rule's row or wired into the node's
  port of the same name; larger holds the direction longer before the curve
  turns for its next point. A spline closed by one line shares both its ends
  with it, and Tangent picked again holds the second. The hold is built into
  the spline's poles (`endHolds` in `src/sketch/spline.ts`) rather than given
  to the solver, so it is exact, moves no point, and cannot fight another
  rule. The curve is a centripetal Catmull–Rom spline, which does not
  loop or overshoot where points crowd together, worked out in the sketch as
  cubic Béziers; the kernel is handed exactly those, as one smooth B-spline
  edge, so what is drawn is what is built. Points snap to a 1 mm grid, and a click
  landing on a point already drawn reuses it, which is how edges join. A line
  chain carries on until Enter or Escape ends it; clicking back on its first
  point closes it. Escape backs out one step at a time — the chain, then the
  tool, then the picks, then the session. Everything drawn is written to the
  node as it happens, so leaving is not what commits the work, and a sketch
  nobody drew in is removed rather than left behind reporting that it is empty.
- **Dimensioning** — *Dimension* is a tool like the drawing ones, and pressing
  it opens its own panel. Click what you want measured — a line, a circle, two
  points, or a line and then a point for how far the point stands off it — and the dimension follows the cursor: move it to where it reads best
  and click to leave it there. It arrives drawn with witness lines and
  arrowheads, its number waiting to be typed over: type and press Enter and the
  sketch follows it. Clicking a second line instead of placing it makes an angle
  of the two. Pressing *Dimension* with something already selected dimensions
  that, which is the short way round.
- **Offsets** — click two lines that run the same way and the dimension is the
  gap between them rather than an angle, which two such lines do not have. One
  of them can be an edge of the body, already in the sketch or not: that is how
  a line is set a distance in from the edge of a face. The dimension brings
  *parallel* with it, since a gap is only a gap while the two stay the same way
  round — unless something already says so, as two edges both drawn upright do,
  in which case it is not said twice.
- **One number for two dimensions** — while a dimension's number is open for
  typing, which it is the moment it is placed, clicking another dimension makes
  this one the same as that one. Not a copy of the value: the two rules now hold
  one number, so changing either changes both, and the node shows one port
  where it showed two. Their numbers are drawn with a doubled border, so a
  change here that moves something over there has an explanation on screen. An
  angle and a length cannot be linked. Deleting one of the two parts them.
- **What a placement means** — two points are three dimensions at once, and
  which one is wanted is said by where the dimension is put: out to the side of
  a diagonal gives its own length, straight up or down gives the width it
  covers, off to one side gives the height. The panel names the one the cursor
  is currently asking for — Aligned, Horizontal or Vertical — and pressing one
  of those names pins it, so a placement that would read as a component can be
  held to the length. A span already square to an axis has no components worth
  the name, so it is always just its length.
- **Measuring from the body** — a sketch on a face can be dimensioned to the
  body it is on, and there is no command for it: with Select or Dimension in
  hand, the edges of the body light up under the cursor and can be clicked like
  anything drawn. Clicking one lays it into the sketch, in the body's own
  orange — a straight edge as a line with its two ends, the rim of a bore as its
  centre, since the centre is what a hole is dimensioned to and it is not
  somewhere a click can land. From then on it is picked, dimensioned and
  constrained against like the rest: an edge and then a circle is how far the
  circle stands off the edge, a corner and a point is the distance between
  them, and Parallel, On line and Coincident all take it. What the body placed
  does not move when the sketch is pushed about, and a dimension that is only
  about the body is refused, because that distance is the body's to set. An
  edge that was clicked and never measured from is taken back out on leaving.
- **Moving things about** — with Select, drag a point, an edge or a circle and
  the sketch follows as far as its rules allow: a point nothing holds goes where
  it is put, a point on a horizontal line slides along it, and a fully
  dimensioned sketch does not move at all. The cursor's pull is solved for
  alongside the constraints and then dropped, so what it could not have is
  refused rather than approximated, and the whole drag is one step to undo.
  Dimensions move the same way: drag one by its number or by its line, and where
  it sits is kept with the sketch, measured against what it measures rather than
  in the plane, so it stays put as the geometry moves under it.
- **Relation marks** — every relation the sketch holds is drawn on it: a bar for
  a horizontal edge, a stroke for a vertical one, `∥` and `⊥` and `=` between two
  of them, a diamond where two points are the same, a ring for concentric
  circles, a ring resting on a bar where two things are tangent, a triangle at
  a midpoint. A relation between two edges marks both.
  Marks sit just outside the edge they belong to and step aside when they would
  land on one another. No standard specifies them: ISO 1101 fixes `∥`, `⊥` and
  `◎` as geometric-tolerance symbols and every CAD program has borrowed those,
  and the rest are a shared convention rather than a rule.
- **Picking a rule** — a mark, a dimension's line and a dimension's number are
  all pickable, and *Delete* or the Delete key takes what is picked out of the
  sketch. Picking a rule highlights it in the list as well, and clicking its row
  in the list picks it on the drawing: the same rule seen twice. One click on a
  number picks the dimension, two clicks is how you get at the number itself —
  which is what keeps Delete meaning the dimension rather than the character to
  the right of the caret.
- **Constraining** — with Select, click points and edges in the 3D view, then
  apply a relation: Horizontal, Vertical, Parallel, Perpendicular, Equal,
  Coincident, Concentric, Tangent, On line, Midpoint. Concentric takes two
  circles, or a circle and a point: a round edge of the body comes into the
  sketch as its centre, so a circle is made concentric with a bore by picking
  the circle and the bore's rim. Tangent takes a line and a circle or arc, or
  two of those. Where the two share a drawn end, that is where they touch, and
  what is held is the direction there — the line square to the radius, or the
  two centres in line with the end — so a line runs smoothly into the arc drawn
  on from it. Where they share none they touch wherever is nearest: the line a
  radius from the centre, or two circles touching from outside, or from inside,
  whichever they were drawn nearer. *Delete* removes what is picked,
  along with every rule that referred to it. The panel says how many degrees of
  freedom are left, lists every rule with its number editable in place, and
  removes one with ×. A relation that would contradict what is already there is
  refused and rolled back rather than leaving the sketch in a state the solver
  cannot make sense of. Press *Edit Sketch* with a Sketch node selected to
  reopen the same session later.
- **What a drawing asserts** — only what it shows: an edge drawn flat is
  horizontal, one drawn upright is vertical, and points clicked on top of each
  other are the same point. Never a length. Inventing lengths would put
  contradictions in a sketch nobody asked to over-constrain, so a fresh drawing
  comes out under-constrained, which is what it honestly is, and the dimension
  tool is how it stops being.
- **Several outlines in one sketch** — a sketch is not one profile. Whatever it
  closes around becomes material and whatever is drawn inside that becomes a
  hole, as deep as you like: a ring drawn inside a hole is solid again. Two
  outlines side by side extrude into two bodies. Nesting decides which is which,
  not drawing order, so a plate with a bore is one sketch rather than a boolean.
- **Profiles are one node** — however complicated the shape, it is a single node
  carrying its own dimensions, named and listed: `originU`, `originV`, then
  whatever the dimension tool added, growing with the drawing. Each is an
  ordinary port, so it can be typed in, driven from a parameter node, or read by
  something else, and each defaults to the value it was drawn at.
- **Reading the graph** — every node says what it makes: Body, Profile, Plane,
  Edges or Value, on a badge in its header, with an accent bar and port colours
  from the same palette.
- **Dimensions are readable as well as writable** — every dimension a node holds
  is offered as an output too, so a bore's radius can drive the fillet that
  breaks its edge without a parameter node standing in between. Drag from the
  dimension on the right of one node to the dimension on the left of another.
- **Adding nodes** — right-click empty space in the graph for Number and the
  arithmetic nodes, placed where you clicked. A Number asks for its name at
  once: a named Number is a parameter, with a slider in the sidebar. Features
  are not offered there; their toolbar dialogs make them with what they need.
- **Expressions** — right-click empty space and choose *Expression*, then
  type a formula such as `width + 2*lid_clearance`. Each name in it becomes
  an input; a name a parameter answers to (its name in lower case, `_` for
  spaces) is linked at once through an avatar of that parameter placed
  beside the expression, so the dependency is a wire you can see without
  wiring it. Tab completes a parameter's name. A name nothing answers to is
  an open input to wire anything into. Renaming a parameter rewrites the
  formulas that use it; deleting an expression takes its avatars with it.
  The formula is parsed by wireCAD, never run as code.
- **Avatars** — right-click a Number or an Expression and choose *Create
  avatar* for a read-only copy of its value, named after it, to put wherever
  the value is used. An expression's avatar shows what it works out, at once.
  It is linked to its source by a wire that is not drawn, except faintly
  while the source or one of its avatars is selected, so parameters and
  expressions can sit together in groups of their own without wires across
  the graph; a rolled-up box offers no port for those links. Double-click an
  avatar's name to go to its source. Deleting the source deletes its
  avatars.
- **Derived values** — a named Expression is read by name in other formulas,
  as a parameter is: name one *Tray width* and `tray_width + 2*gap`
  elsewhere links to it. A formula that would read itself, or something that
  reads it, is left with that name open.
- **Renaming** — double-click a node's name to change it. Clearing the field
  puts the type's own name back.
- **Dimensions live on their node** by default, in a field you can type into.
  Pulling one out to a Number node earns you a sidebar slider and lets two
  features share it, and the graph is there for that — but it is something you
  choose, not what drawing a box costs. Nothing in a new document is wired to a
  parameter.
- **Undo** — Ctrl+Z and Ctrl+Shift+Z, or the toolbar buttons. A slider drag is
  one undo step.
- **Library** — designs are kept in a private GitHub repository of your own,
  browsed like a file manager: folders, a picture of each design, what was
  opened recently. *Library* (Ctrl+O) or the design's name in the toolbar
  opens it. Connecting takes the repository's name and a fine-grained token
  limited to it, with *Contents: read and write* only; the panel says how to
  make one. *Save* (Ctrl+S) writes the open design back where it came from as
  its next version, one commit with its picture; Ctrl+Shift+S saves a copy
  under another name. Each design's versions are listed, newest first, and an
  old one opens as an unsaved change, so saving it makes it the newest again.
  Designs and folders are renamed, moved and deleted from the panel, and a
  design keeps its versions across a move. A save over a change made somewhere
  else (another computer, or GitHub itself) is refused, and the panel offers a
  copy instead. The toolbar names the open design and its version, and marks
  it *unsaved* until it is; where the node editor's layout puts nodes is not a
  change. *Open file…* and *Download* in the panel still read and write a
  plain `.json`. The document also autosaves to browser storage as you work,
  so a refresh resumes where you left off. *New* is an ordinary edit, so
  Ctrl+Z brings the previous model back.
- **Fillet** rounds the edges you pick, at one radius, and **Chamfer** bevels
  them at one distance. Press either, then click edges in the 3D view — they
  light up as you hover and turn blue once taken; clicking a picked edge again
  drops it. The fillet keeps the edges it was given itself, shown on its node
  as one row with a count; the row's *expand* button brings them out as an Edge
  Selection node wired back in, to be looked at or wired into a chamfer as
  well, and *fold* takes them back. Picking nothing and wiring a solid straight into
  the node still takes every edge, which is what these nodes did before
  selections existed. **Shell** hollows it to
  a wall thickness, leaving open whichever faces you click — as many as you
  like, a box open at the top and at one end, say. Clicking a face already
  picked takes it out again. The preview of the shell stands over the body as
  you go, and the body stays on screen in outline underneath it, which is what
  the next click picks from. Each opening is stored as the same
  normal-and-rank reference a face plane uses, so it survives the model
  changing underneath it.
- **Filleting before shelling** is the usual order for a moulded part, and it
  works: the wall stays uniform through the corners and each inner radius comes
  out as the outer radius minus the wall. The one rule is that every fillet
  radius has to be larger than the wall thickness, since an inner radius of zero
  or less has nowhere to go. Shell says so rather than guessing when it cannot.
- **Splitting a body** — *Split Body* cuts one body into two along a plane (an
  origin plane, an offset plane, any plane node) or along a surface — one or
  the other, chosen in the dialog, which waits for one before it previews
  anything. A surface is used as it is, so it has to reach past the body on
  every side; one that stops inside only notches it, and is refused saying so.
  The surface stays on screen afterwards, as the tool a cut was made with.
  The two halves come out of one node as two bodies, named by side: **Front** is what lies on the side the
  plane's normal, or the surface's front, points to, **Back** the rest. For a
  bent surface that is decided by the part of each piece's boundary lying on
  the surface, not by where the piece's middle is, so the L-shaped piece left
  outside a bend is placed as surely as a block. A name by side stays right
  however the body changes, so a fillet on the front half keeps meaning the
  front half. Each half is handed on by a node of its own, a *piece* named
  Front or Back, with its own eye: that is what is hidden, renamed, moved and
  filleted, and the Split Body node itself shows nothing. Deleting the split
  takes its pieces with it. A file saved before pieces existed gains them when
  it is opened. Each half is a body of its own everywhere else: click it to
  select it alone, fillet it, move it, export it. A side that comes out in
  several pieces — a plane through both legs of a U — stays one body. A plane
  that misses the body, or only touches a face of it, is refused with a reason
  rather than handing the body on uncut, and the pieces are checked to add up
  to the body, because the kernel does not say when it has failed.
  Suppressing a split hands the whole body on through *Front* and nothing
  through *Back*, so whatever was built on the back half says it has nothing to
  work on: the split did not happen.
- **The Structure panel** — the sidebar lists the bodies the design is made of.
  A body is named where it was born — the extrude that made it, or the side of
  the split it came from — and keeps that name through every feature done to
  it since: the block that was filleted, bored and moved is still *Block*. A
  join keeps the base's name and the tool is used up; a cut keeps the target's.
  The list comes from the graph, not from what is on screen, so a body hidden
  with the eye is still listed, in italics. Clicking a row selects that body as
  clicking it in the view does, and feeds a dialog waiting for one. Its
  right-click menu hides and shows it, as the eye on its node does.
  Double-clicking a row renames the body where it was born, which is the node
  that made it: for a half of a split, its piece node, which Split Body's
  dialog names as the halves are made. An empty name hands a piece back to
  *Front* or *Back*.
  Components, instances and joints join the panel as they are built
  (`docs/product-structure.md`).
- **A body's colour** — the round swatch on a body's row in the Structure
  panel opens a colour picker, and the body changes colour as one is picked;
  *Colour…* in the body's right-click menu, there or in the view, does the
  same. Like a name, the colour is kept where the body was born and holds
  through every feature done to it since; that node shows a dot of it in the
  graph. A half of a split starts the colour of the body it was cut from.
  *Default colour* hands it back. A colour is presentation: changing one
  rebuilds nothing, and a whole session in the picker is one undo.
- **Surfaces** — a body is a solid or a *surface*: a sheet, open rather than
  closed. A sketch that does not close is no longer an error: a run of lines
  that stops short is a curve, and an extrude of a sketch that closes nothing
  defaults to *New surface* and says so. New surface sweeps every curve in the
  sketch, closed outlines included, so a rectangle swept as a surface is a tube
  with its ends open; New body, Join, Cut and Intersect take only what the
  sketch closes, so a line drawn beside an outline grows no sheet off a solid.
  A surface is drawn from both sides, orange in front and grey-blue behind,
  because which way it faces matters: it is what will decide which side of a
  cut is the front. It faces the way its curve was drawn — the way the first
  line drawn in it runs — so drawing the curve the other way round turns it
  over. Surfaces are picked, selected, moved and listed like any body, marked
  *Surface* in the Structure panel. What only a solid can have done to it —
  fillet, chamfer, shell, delete face, the booleans, a split — refuses a
  surface and says so, rather than letting the kernel hand back something
  wrong. STEP exports surfaces; STL, which is for printing, leaves them out and
  says how many it left.
- **Copying a face** — *Copy face as surface*, from a face's right-click menu,
  takes that face off as a sheet of its own and leaves the body whole. The face
  is named by where it sits, as *Delete face* names one, so a curved face can
  be copied as well as a flat one.
- **Offsetting a surface** — *Offset Surface* makes a copy of a surface moved
  along its own normals: the way it faces is the way a positive distance goes.
  Where it is flat it keeps its size; around a bend it grows on the outside,
  rounding the corner, and shrinks on the inside. The surface it was made from
  stays where it was. Clicking a face of a solid for it, rather than a surface,
  copies that face off first: the dialog puts a Copy Face node in front of the
  offset, so the graph says what was done. A solid selected beforehand is not
  taken as the surface; the dialog waits for a face of it to be clicked.
- **Thickening a surface** — *Thicken* grows a surface into a solid of the
  thickness given: along its *Front* (the side drawn in its colour, not the
  cooler back), behind it on its *Back*, or half each way on *Both sides*. A
  bend is mitred at its corner, a curve is followed round, a tube becomes a
  pipe and a hole is walled. The surface becomes the solid — the same body,
  carried on, with its name — rather than a solid appearing beside it. As with
  Offset Surface, a face of a solid clicked for it is copied off first, so a
  plate can be grown off a face without drawing it again. A thickness the
  surface curves too tightly for is refused rather than built wrong.
- **Stitching surfaces** — *Stitch* sews surfaces that meet edge to edge into
  one, and a solid if they close up; its *Closed* output says which it made.
  It takes any number: clicked one after another in its dialog, or wired in
  the graph, where the node always keeps a free slot after the last one wired
  (`NodeSchema.grows`). The result is the first surface carried on, under its
  name and colour; the others are taken off screen as used. Surfaces that do
  not all meet are refused, with how many separate pieces they make.
- **Moving a body** — *Move* shifts a body along X, Y and Z, and where the move
  lands in the chain decides what that means. Moving the last body picks the
  whole thing up, bores and fillets and all, as if you had lifted it. Moving a
  body that other features are built on puts the move *before* them, so the
  block shifts and the bore stays where its sketch puts it: the block has moved
  relative to its own features. Both are the same operation — a move goes into
  the chain at the body it is given, taking everything that was reading that
  body with it, and at the end of a chain, where nothing is reading it, that is
  an ordinary append.
- **The move gizmo** — three arrows, one per axis, standing where the body was
  when you started rather than following it as you pull. Drag one and that
  number follows in tenths of a millimetre, or type the numbers instead.
  Translation is the only transform offered, because it is the one that leaves
  the way this program names faces and edges untouched: an edge is matched by
  its fraction of the body's bounding box and a face by its normal and rank, and
  moving a body changes neither. Rotation changes both, and wants its own
  thinking before it is offered.
- **Export** — *STL* writes a binary mesh for printing, *STEP* writes the actual
  B-rep for other CAD tools, both in millimetres. Both are in the right-click
  menus, on what was right-clicked: a node in the graph exports every body it
  makes, a body in the view exports that body alone, a row in the Structure
  panel its body, and a right-click on the panel around its rows exports the
  whole design. Sketches are never exported.

When the kernel refuses an operation the node says so and the rest of the model
stays cached, so it is cheap to adjust a radius and try again.
- **Viewport** — orbit with the left mouse button, zoom with the wheel, click a
  body to select it. Edge picking only ever hits solids, so a profile lying in
  the same place cannot swallow a click meant for the body underneath it.
- **Showing and hiding** — a result that something downstream consumes steps out
  of the way, so extruding a profile takes the profile off screen and leaves the
  body. The ◉ on a node's header overrides that, and the glyph shows what is
  actually being drawn rather than what was asked for. Pressing it again hands
  the node back to the automatic rule rather than pinning it to the opposite, so
  two presses leave the node as they found it: a node pinned *hidden* while the
  model was hiding it anyway looks like nothing has happened, and would only
  show up later, as the one thing missing when you go looking at it. The setting
  is part of the document, so it saves and undoes with everything else — and it
  never applies to the node you have rolled the view back to, because asking to
  look at a feature is not the same question as asking whether it is in the way.
- **The graph lays itself out** — after every change the node graph works out
  where each node belongs and glides it there, then rests. Wiring decides the
  columns: a node sits at least one column right of everything it reads, so a
  feature spliced into the history gets a column of its own and what came
  after it moves along. Within a column, each node is pulled level with the
  ports it is wired to, which keeps wires short and straight, and sorting by
  that pull takes most crossings out. Nodes never overlap, and keep a margin.
- **Pinning a node** — drag a node somewhere and it stays where you drop it,
  marked with a pin; everything else lays itself out around it, and makes room
  while you drag. The pin, or *Unpin* in the node's menu, hands it back to the
  layout. Pins are saved with the document.
- **Grouping nodes** — click a node to select it, Shift- or Ctrl-click to pick
  more, or drag across the background to pick what the box touches; then press
  Ctrl+G (or *Group* in a picked node's menu). The nodes roll up into one box
  named after the node they end in: its ports are the wires that cross it, plus
  the result of whichever node in it nothing reads yet, and each of those is
  that node's own port, so wiring to the box wires the node inside it. ▸ opens
  the group where the box was, as a shaded frame fitted round what it holds,
  with its name and ▾ large in the top-left corner; drag the frame by that bar
  to move everything in it, and click the bar to pick it all. A box reports the
  worst status inside it, so an error in a rolled-up chain is still seen.
- **Groups inside groups** — a group whose nodes are all picked goes into a new
  group whole, so boxes gather into bigger boxes; picking nodes inside an open
  group makes a group inside that one. What is gathered has to be at one level
  — all loose, or all in the same group — and a group cannot skip a node:
  Sketch and Fillet without the Extrude between them would be a box feeding the
  node that feeds it. Both are refused, saying why. Ctrl+Shift+G, or *Ungroup*,
  lets go of one group and hands what was in it to the group around it.
  *Remove from group*, in a node's menu, takes that one node out, into the
  group around: a node at either end of the group's chain can go, and one in
  the middle is refused, since the wire through it would leave the group and
  come back.
- **Groups are laid out as blocks** — an open group's frame is laid out inside
  first and then placed as one block, so nothing that is not in a group ever
  sits in its frame. A group that rewiring has made impossible to keep together
  is laid out loose, drawn dashed and red, and says which node is in the way.
  Grouping is presentation only: it saves, autosaves and undoes with the
  document and never re-solves the model.
- **Node editor** — the left button selects: click a node, or drag a box across
  the background. The middle button pans, wherever it is pressed; the wheel
  zooms. Drag a node by its header. Drag between ports to wire them; drag away from a connected input to
  detach it; click a wire to cut it. Unwired numeric inputs are editable in
  place. Delete removes the selected node, healing the chain over it.
- **Right-clicking a body** — the view has the same menu the graph does, because
  a body on screen and the node that made it are two views of one thing: *Edit*,
  *Roll back to here*, *Rename*, *Hide*, *Suppress* and *Delete* all mean what
  they mean in the graph, and are run by the same code. On top of them come the
  things only a face can offer — *Sketch on this face* starts a drawing on the
  face under the cursor, and says so rather than going quiet when that face is
  not flat; *Delete face* takes the face off. Right-*dragging* still pans the
  view: a menu only opens where the button went down and came back up in the
  same place.
- **Deleting a face** — *Delete face* removes the face and heals its neighbours
  together over the gap, leaving a solid: deleting the wall of a bore fills the
  bore in, deleting a rounding makes the corner sharp again. It is not punching
  a hole, which would leave an open shell that cannot be booleaned or exported
  as a body, so a face that cannot go without leaving one — the outside of a
  block, say — is refused with a reason rather than quietly doing nothing. Like
  a move, it goes in where the body is rather than on the end of the chain, so
  what is built on that body stays built on the healed one.
- **Right-clicking a node** — a menu of what can be done to it: *Edit*, *Rename*,
  *Hide* or *Show*, *Suppress*, *Delete* and *Delete branch*. Every entry says
  what it will cost before it is chosen, and an entry that would mean nothing for
  that node stays where it is, greyed, saying why — a gap reads as the menu not
  having thought of it.
- **Editing a feature** — *Edit*, from a node's right-click menu, reopens
  whatever built it: a sketch goes back to its drawing session, and anything a
  toolbar dialog made reopens in that dialog holding the values it has now.
  Opening one rolls the view back to it, so what is on screen is what that
  feature made rather than what came after it — with what it was made *from*
  put back beside it, as an outline: the body the edges were picked off, the
  profile that was extruded. A reopened fillet shows the edges it holds, lit on
  that body, with its radius arrow on the last of them; a shell gets its arrow
  back on the face it opens. Reopening a feature looks like making it did.
  Closing the dialog gives the model back. Changing a number changes the feature as you type — there is no
  preview, because what is on screen is already the thing being changed — and
  *Done* keeps it while *Cancel* puts the numbers back and leaves no undo step
  behind.
  A reopened Move brings its arrows back with it. What the feature is built on
  is shown but not offered: pointing a fillet at another body means new nodes
  and moved wires, and the graph is where wires are moved.
- **Looking at the model as it was** — *Roll back to here*, from a node's menu,
  shows the model at that point in its history: that node's own result is on
  screen again, and everything built on it is drawn as an outline, so you see
  what you are working on and what it will disturb at the same time. Nothing is
  recomputed to do it. Every node's output is a value that already exists after
  a solve — the block before the bore did not stop existing when the bore was
  cut — so rolling back only changes what is drawn, and *Return to now* is
  immediate. The history is a strict timeline: what was made after the node
  had not happened yet, wherever in the graph it sits, so a body on a branch
  of its own made later is outlined along with what is built on the node, and
  a sketch made later for some later feature is not there at all. A graph has
  no clock, so the order is the order nodes were added in, kept in the
  document; whatever an earlier node is made from counts as earlier, even an
  input added later and wired in under it. The Structure panel lists the
  bodies as they were there, and the node editor dims what had not happened.
- **Building at a point in the history** — a feature made while the view is
  rolled back goes *in* at that point rather than onto the end of the chain, and
  the view stays there so the next one follows it. It goes in at that point in
  time too: it is put in the document's order right after the node rolled back
  to, before everything made later. A sketch started there moves the view on
  to itself, so it is on screen while it is drawn. This is the same splice that
  moving a body uses, and it is the general answer to where a new feature
  belongs: at the marker, or at the end when there is no marker.
- **Deleting from the middle** — *Delete* takes the node out and joins what it
  was reading to what was reading it, so deleting a fillet leaves the body it was
  rounding and everything built on the fillet goes on being built on the body.
  Where nothing can stand in — an extrude turns a sketch into a solid, and a
  sketch is no substitute — the menu says how many nodes will be left wanting an
  input rather than refusing the delete, because that is the truth about what
  happened. *Delete branch* takes the node and everything that would have nothing
  left to read, counted before it is chosen; a bore its own profile still feeds is
  not counted, because losing the body it was cut from does not take it with it.
- **Suppressing a feature** — *Suppress* holds a feature back without losing it.
  The node stays where it is, greyed and dashed, keeping its wires and its
  numbers, and hands its input on untouched, so the model becomes what it would
  be without that feature and *Unsuppress* brings it back. A suppressed node
  still publishes its dimensions, so a radius driving something else goes on
  driving it. Only a node something passes through can be suppressed; an extrude
  has nothing to hand on but the solid it was asked not to make, and the menu
  says so. The setting is part of the document, so it saves and undoes with
  everything else.
- **What a suppression turns off** — a held-back feature that hands nothing on,
  or hands nothing through one of its outputs, leaves what was built on it with
  nothing to work on. The graph says so: each node turned off is dimmed with an
  *off* chip naming the suppressed node that did it, and clicking the chip goes
  there; the wires that now carry nothing are dashed; and the suppressed node
  says how many it turned off. A node that still evaluates, built on what was
  handed through, is not marked: it was not turned off, only given the model
  as it was without the feature.
- **Sidebar sliders** — drive the same ports the node editor exposes, so moving
  one updates the other.

Each node header is tinted by what the last solve did with it: orange for
recomputed, blue for served from cache, red for failed.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm test` | The unit suite: everything that needs no kernel, in about two seconds |
| `npm run test:kernel` | `*.kernel.test.ts`: nodes evaluated on the real OpenCASCADE build, in about six seconds |
| `npm run test:all` | Both, as the deploy runs them |
| `npm run typecheck` | TypeScript, no emit |
| `npm run build` | Production build |
| `npm run verify:browser` | Drives a running dev server in Chromium and reports solve statistics |
| `npm run verify:edges` | Checks the Fillet and Chamfer dialogs pick edges by clicking them in the view |
| `npm run verify:profile` | Checks a profile shows its named dimensions on its node |
| `npm run verify:links` | Checks one node's dimension can drive another's, and that renaming sticks |
| `npm run verify:constraints` | Checks drawing and dimensioning a constrained sketch in a sketch session |
| `npm run verify:datums` | Checks the origin planes are clickable, feed a dialog, and give way to a body in front of them |
| `npm run verify:glyphs` | Checks relations are drawn on the sketch, and that picking one and pressing Delete takes it back |
| `npm run verify:drag` | Checks a sketch can be pushed around by hand, and that where a dimension is put decides what it measures |
| `npm run verify:preview` | Checks a feature dialog shows what it is about to make, and leaves nothing behind when cancelled |
| `npm run verify:ghost` | Checks a selected node shows what it is responsible for, and lets go of it again |
| `npm run verify:expressions` | Checks an Expression typed in the editor links its names to their parameters through avatars, drives a feature, follows a rename, drops what a shortened formula no longer names, undoes in one step, and takes its avatars when deleted |
| `npm run verify:menu` | Checks a node's menu says what deleting it would cost, and that a suppressed feature is held back rather than removed |
| `npm run verify:appearance` | Checks a colour picked from a body's swatch is the colour it is drawn in, marked on the node it was born at, kept through a Move, undone in one step, kept over a reload, and handed back from the menu, without a solve |
| `npm run verify:stitch` | Checks Stitch from the Surface tab takes surfaces clicked one after another, drops one from its list, previews and creates the sewn surface in place of them with a spare slot, and closes into a solid of the right volume when two caps are wired into it |
| `npm run verify:thicken` | Checks Thicken from the Surface tab grows a selected surface into a solid of the right volume, previewed before Create and replacing the sheet after, and copies off and thickens a face of a solid clicked while it waits |
| `npm run verify:move` | Checks a move at the end of a chain shifts the whole body, and one in the middle leaves what was cut from it where it was |
| `npm run verify:edit` | Checks a feature reopens on its own values, changes live, and is put back by Cancel |
| `npm run verify:viewport-menu` | Checks a right-click on a body offers what the node offers, scoped to the face under the cursor, and that right-dragging still pans |
| `npm run verify:references` | Checks a sketch on a face can be dimensioned to the body's edges, and follows the body when it changes |
| `npm run verify:operation` | Checks an extrude defaults to cutting what it runs into and joining what it stands on, and that a choice made by hand stays |
| `npm run verify:offset` | Checks an offset plane is drawn while it is set up, from a datum or a face, and that its arrow drags the distance |
| `npm run verify:trace` | Turns path tracing on and checks a still view gathers samples, the traced image replaces the bodies' pixels and nothing else, moving drops it at once, and turning it off restores the rasterised bodies exactly. Slow: the tracer's shader takes a minute or more to compile in SwiftShader |
| `npm run verify:spacemouse` | Feeds a SpaceMouse's reports to the app and checks the view pans, zooms, turns and stops the way the cap is pushed, and holds still while sketching |
| `npm run verify:groups` | Checks nodes roll up into one box whose wires meet its ports, open out marking only their own nodes, refuse to skip a node in between, and survive undo and reload without touching the model |
| `npm run verify:picking` | Checks every plane the design makes is drawn and clicked wherever a plane is asked for, that a sketch is clicked by region or line wherever a profile is, an extruded one included, and that a Structure row hides and shows its body |
| `npm run verify:rollback` | Checks the view rolls back to a node, outlines what is built on it, and builds new features in at that point |
| `npm run wirecad -- <command>` | Builds a design by command on the real kernel and publishes it to the design library, for a model working in a terminal (`docs/agent.md`) |
| `npm run verify:wirecad` | Checks `wirecad` measures what it builds, publishes into folders as versions, removes an older thumbnail, and refuses to write over a design changed elsewhere; and that `look` draws it, the picture travelling with the version it is of. Uses a repository on disk, and Chromium for `look` |

Both `verify:` scripts need `npm run dev` already running. Set `CHROMIUM_PATH`
if Playwright's bundled browser is not available.

## How it is put together

```
src/core/      graph document, node registry, content-addressed evaluator
src/geometry/  OpenCASCADE loading, tessellation, shape disposal
src/nodes/     node definitions (arithmetic, sketches, solids)
src/worker/    kernel + evaluator in a Web Worker, mesh transfer protocol
src/ui/        node editor canvas, CAD feature dialogs, layout
src/input/     SpaceMouse: report parsing and shaping, and the WebHID glue
```

The graph is the only source of truth. Evaluation is content-addressed rather
than dirty-flagged: a node's cache key hashes its type, its unwired literal
inputs, and the hashes of its upstream producers. Node identity, position and
label are excluded, so moving nodes around costs nothing and structurally
identical subgraphs share results. Editing a parameter recomputes only its
downstream cone.

The kernel, the graph replica and the evaluator all live in a Web Worker. The
main thread posts the whole document on every change — affordable precisely
because unchanged nodes are a hash lookup — and gets back per-node status plus
tessellated meshes as transferred buffers.

## Referring to a face

Naming a face so it survives a rebuild is the topological naming problem: face
ordering is not stable across kernel rebuilds, so "face 7" silently becomes a
different face the moment the model changes.

A `Face Plane` node stores a reference direction and a rank instead, and
re-resolves on every solve: among the planar faces pointing that way, take the
n-th counting from the furthest along the normal. The top of a box stays the top
of a box when the box is resized, and a boss added on top takes rank 0 while the
original top becomes rank 1 rather than being confused with it.

Two properties matter more than the heuristic itself. The reference is an
ordinary node with ordinary numeric inputs, so a wrong match is visible in the
graph and can be corrected by editing a field. And when nothing matches, the
node fails loudly — `Rank 5 is out of range: only 1 face(s) face that way` —
instead of quietly attaching to whatever face happens to be there.

The stronger approach is to name faces by provenance, using the kernel's own
`Modified`/`Generated` history to track which operation produced which face.
That can replace the matching rule without changing the graph.

## Hollowing a filleted body

Shell has two implementations, and which one runs depends on the input.

The first is the kernel's own `BRepOffsetAPI_MakeThickSolid`, one call that
hollows a solid and drops the chosen face. It gives the cleanest topology, and
on an unfilleted body it is what runs.

It cannot run on a filleted body in this build. OpenCASCADE's offset algorithm
uses C++ exceptions for internal control flow, and `opencascade.js` compiles the
kernel with exception catching disabled — `make.py` has the
`DISABLE_EXCEPTION_CATCHING=0` flag commented out — so the throw lands in a
runtime that cannot dispatch it and the call dies with `___cxa_can_catch is not
defined` or `wasmTable.get(...) is not a function`. Every fillet-then-shell
combination fails this way: both join types, radii from 1 to 5 mm, walls from 1
to 2 mm, tolerances from 1e-6 to 1e-2. The 2.0 beta behaves identically. This is
a property of the published WebAssembly build rather than of OpenCASCADE, which
is why other applications on the same kernel hollow filleted parts routinely.

So when the first path fails, Shell models the hollow instead:

1. offset the body inward by the wall thickness, giving the cavity;
2. subtract the cavity from the body;
3. sweep the cavity's own opening face back out by the wall thickness and
   subtract that, which removes the wall over the opening and nothing else.

Every step is a boolean or a plain offset, and those survive the missing
exception runtime. The wall is uniform by construction, since the cavity *is*
the body offset inward.

Two measured details make this safe. `MakeOffsetShape` returns a bare
`TopoDS_Shell` rather than a solid on filleted input, and a boolean against a
shell reports not-done instead of raising, so the shell is wrapped and
re-oriented before use. And when the wall is at least as thick as the smallest
fillet radius — where the inner radius would be zero or negative — the offset
still reports success while returning several disconnected open shells enclosing
no volume. Nothing raises; the result is silently empty. Shell checks for a
single closed shell of positive volume and refuses with a reason instead.

`src/nodes/modify.kernel.test.ts` pins this down against the real kernel: it
hollows a plain box to its exact volume, hollows boxes filleted wider than the
wall and checks the outside is untouched and the material amounts to a wall a
little under the thickness asked for, and checks that a wall as thick as the
fillets is refused with its reason. A path that quietly returns the unhollowed
body or an empty shape fails the run.

## Referring to a face that has no normal

`Face Plane` names a face by the way it points and its rank among the faces
pointing that way, which is exact for a plane and useless for anything else. The
two faces most worth pointing at — the wall of a bore, a rounding — are curved,
and have no single normal to be named by.

So *Delete face* names a face the way a selection names an edge: by where its
area-weighted centroid sits **as a fraction of the body's bounding box**, which
does not move when the body is resized, together with its area. The fraction is
what survives editing; the area is what tells two faces apart when they share a
place, as a small boss and the large face it sits on do. Matching takes the
nearest candidate in that fractional space, after discarding any whose area has
changed by more than a generous factor, and refuses rather than guessing when
the nearest is still too far — the same discipline the edges keep.

The area tolerance is deliberately loose. The face being named is usually the
one being changed, and a bore whose radius doubles is still that bore; the area
is there to separate faces that share a place, not to insist a face keeps its
size.

## Referring to an edge

Edges have the same naming problem faces do, and a worse version of it: there is
no normal to sort them by. A stored selection holds, per edge, the midpoint by
arc length, the chord direction, and the length — but the midpoint is kept as a
*fraction of the body's bounding box* rather than in millimetres.

That is what makes a selection survive editing. Widening a 60 mm box to 80 mm
moves the midpoint of every vertical edge, so an absolute position would go
looking in the wrong place; the fraction does not move at all. Matching then
takes the nearest candidate in that fractional space, after discarding any whose
chord points a different way, and refuses rather than guessing when the nearest
is still too far. `src/nodes/modify.kernel.test.ts` holds this to account: it
fillets four vertical edges, then widens and heightens the body underneath the
selection and checks the volume against what those four rounded corners should
leave.

The selection is kept on the fillet or chamfer itself, as an input of numbers,
seven to an edge; a shell keeps its open faces the same way, four to a face. A
node beside every feature to hold them was clutter nobody asked for, so the
node row's *expand* button brings the list out as an `Edge Selection` (or
`Face Selection`) node only when wanted, wired into that row, and *fold* takes
it back (`src/core/lists.ts`). Either way the feature reads the same numbers,
so neither changes the model. A list that has been wired into a second feature
will not fold, since that would take it from under the other; a document saved
when every fillet came with its own Edge Selection node has them folded in when
it opens.

## Dimensions as outputs

Every numeric input a node has is also published as an output of the same name,
so one dimension can drive another directly. A node never restates these when it
evaluates: the output carries `echoes`, naming the input it repeats, and the
evaluator fills it in. That keeps the geometry code about geometry, and means a
node type gets this by being wrapped in `echoDimensions` rather than by
remembering to return its own inputs.

An echoed output sits on its input's own row, so a dimension always reads across
— Radius in on the left, Radius out on the right — however many other outputs
the node has. Echoes claim their rows first and the node's real outputs take
what is left, from the top; a row with nothing on one side stays empty rather
than closing up, because closing it up is exactly what would put a dimension
next to the wrong label.

## Dimensions on the drawing

A dimension is drawn on the sketch the way it is on paper: witness lines out to
a dimension line, arrowheads at both ends, the number in the middle. The lines
go into the scene, in the interface's own cyan, because they are the interface
talking about the sketch rather than part of it.

The numbers do not. Each one is a text field laid over the canvas at the
dimension's position, because a number you can click into and type over is the
whole of what makes a dimension feel like a dimension rather than a row in a
list. A new dimension puts the cursor in its own field with the value selected,
so the measured number is already there to be typed past.

Everything about the drawing is sized in pixels and converted through what a
pixel is currently worth in millimetres, so dimensions keep their proportions as
the view zooms rather than growing with the model. The offset goes to whichever
side faces away from the middle of the drawing, so a dimension lands outside the
shape rather than across it.

## Measuring a sketch from the body

A sketch on a face has nothing to measure from but the face, and the face is not
in the sketch. So an edge of the body can be laid into it. Its ends, dropped
onto the sketch plane along the normal, become points in the sketch like any
other — with one difference, which is the whole of the feature: the solver is
not allowed to move them. They keep their place in the vector of unknowns, so
every constraint reads them exactly as it reads any other point, and simply
have no column in the Jacobian. Nothing can ask them to move, because nothing is
ever told that they could.

That is why there was nothing to add to the dimension tool or to the relations.
A point the body placed is a point; a reference line is a line. Every rule the
sketch already understood works against them unchanged.

The reference itself is stored the way a fillet's edge selection is: the edge's
midpoint as a fraction of the body's bounding box, its direction and its length,
re-resolved against the body on every solve. So the sketch reads the body
through a `Measures from` input, wired the first time an edge is clicked, and a
dimension to an edge follows that edge when the body is resized. It needs to:
a face plane's origin is the middle of its face, which moves when the face
changes shape, so a sketch that only remembered coordinates would drift with it.

Both sides place the references from the same description of the edges. The
worker has the shape and the view has the mesh it is drawing, but an edge's ends
and a rim's centre are recorded with the tessellation, and one function turns
those into points on the plane — so the drawing on screen is already where the
solve will put it. A rim's centre is taken as the centre of the circle through
three of its samples rather than as their average, because the two sides sample
at different densities and an average would only agree for a circle sampled
evenly.

Three things had to give way to make it sit comfortably.

**A reference line bounds nothing.** A profile is made of what was drawn, not of
what it was drawn against, so the walk that recovers closed loops skips
reference lines — otherwise the first edge clicked would be reported as a loose
end.

**The origin lock gives way.** A sketch is pinned by its first point so a solve
cannot slide the whole drawing about, which is a stand-in for nobody having said
where it goes. A dimension to the body is somebody saying. Left alongside it,
the lock would agree with that dimension until its number was changed and
contradict it from then on, so wherever the two say the same thing — which the
solver's count of redundant rows detects — the lock is the one that goes.

**A reference is removed by name.** Two edges that meet share their corner in
the sketch as they do on the body. Taking a reference out by asking for its
points took every reference sharing a corner with it; a unit test for exactly
that is how it was found.

A reference whose edge can no longer be found fails the sketch with a reason
rather than leaving the point where it last was, and an edge that has changed
from a span into a rim, or the reverse, is not the edge that was referred to.

## Defaulting an extrude's operation

Which operation an extrude wants is a guess about intent, and most of it is
answered by the geometry. So while the dialog is open the worker builds the bare
prism — the profile swept by the distance, combined with nothing — and asks the
kernel what it shares with every body on screen. A shared volume means the
extrusion runs into that body. Failing that, two slabs a micron thick, one just
behind the profile and one just past the far end, are tested the same way: if
either shares volume with a body, the extrusion lies against it without entering.

It is asked of the kernel rather than read off which face the sketch is on,
because a sketch on one body can reach another, and a body that is not convex
can be run into by an extrusion pointing away from it.

Two details keep it honest. The bodies are the ones that would be on screen
*without* the extrude: a preview cutting a body takes that body's place, and the
question is about the body, not about what the preview has already done to it.
That also makes the answer independent of the operation it chooses, so choosing
one — which rebuilds the preview and asks again — gets the same answer back and
changes nothing, which is what stops it going round. And a boolean the kernel
would not finish counts as no answer rather than as no overlap, because with
exceptions off a failure returns something wrong, and read as "nothing there" it
would quietly leave the extrusion a new body inside another.

The rule from that answer to an operation and a target lives in
`src/ui/extrude-default.ts`, tested on its own. Running into a body outranks
resting on one, because an extrusion that enters a body and is left a new body is
two solids in the same space, which is never what was meant.

## Laying out the graph

`planLayout` in `src/ui/layout.ts` is a pure function from a graph to where its
nodes go, tested without a browser; `LiveLayout` reruns it after any change
to the wiring and glides nodes to the answer. A changed value is not a change to the
wiring and replans nothing, unless it gave the node other ports (a formula, a
grown slot): the plan starts from where nodes are, so asked again it need not
give the same answer, and a slider dragged across a large graph moved it.

Columns come from a forward pass — at least one step right of every input — and
a backward pass that pulls a node with nothing upstream of it (a profile, a
parameter) right up against the first thing that reads it, instead of leaving
it at the far left with a long wire. Heights come from rounds of relaxation:
each node moves to where its ports line up with the ports it is wired to, each
column is sorted by that (the barycentre heuristic, which is what removes most
crossings), and then laid out top to bottom with a margin, each node as near as
it can be to where it wants to be. Overlapping neighbours merge into a block
placed at the weighted mean of what its members want, which is the least total
movement that keeps them apart.

Where a whole connected group sits is not something the wires decide — any
height straightens them equally — so after each round each group is shifted
back to keep its average height where its members already were. It is held per
group rather than per node, and that was learned the hard way: a hold on each
node strong enough to keep a group in place stops a chain lining up, and one
weak enough to let it line up lets anything else drag the whole group after it —
a new node made far below everything else, or a neighbour pinned somewhere
new. New nodes do not count towards where their group sits, for the same reason.

Groups that hold only numbers (parameters, expressions and their avatars),
joined to the rest only by avatar links, are laid in a row along the top, a
group after the groups it reads, with everything else under them: the
*Parameters*, *Derived*, then the parts that a person arranges by hand.

An avatar's link to its parameter does not count: an avatar stands where its
value is used, and pulling it back toward the parameter would bring back the
long wire it exists to hide.

A pinned node is an obstacle in every column it overlaps, and its wires pull
only weakly on what they reach, so the rest of the graph makes room for it
rather than chasing it. A node after a pin moves only as far as the pin forces
it, not to the next whole column, which would drag everything behind it along.

## Two dimensions, one number

A rule has always named its number rather than owned it: a constraint carries
the name of a dimension, and the node grows one port per name. Nothing said two
rules could not carry the same name, and removing a rule already checked whether
another still used its number before dropping it. So linking one dimension to
another is renaming — the rule is given the other's name, its own number goes if
nothing else holds it, and the solver, the node's ports and the worker need no
change at all.

What did need changing is everything that had quietly used the name as an
identity for the *drawn* dimension: its text field, where it was dragged to,
which rule a click on its number means. Two rules with one name would have
shared one field, laid over whichever was drawn last. A drawn dimension is now
known by a key — the name, with a count on the end for each rule after the
first that shares it — and the name is only ever the number's.

## Solving a sketch

A `Sketch` node holds points, the lines and circles joining them, and the rules
those have to satisfy. The shape is whatever satisfies the rules, so the node's
dimensions are the handles: every dimension the sketch names becomes a port,
editable in place or driven from elsewhere, and the solver decides where the
geometry lands.

Constraints come in two kinds, and they are drawn differently because they are
different: a dimension shows itself, since it has a number on it, and a relation
needs a mark or it is invisible — which leaves a sketch moving in ways nothing on
screen explains. Dimensions carry a number — distance, horizontal
or vertical distance, radius, angle, and locking a point's U or V. Relations
carry none — coincident, horizontal, vertical, parallel, perpendicular, equal,
concentric, tangent, point-on-line and midpoint.

The solver is least squares. Each constraint contributes residuals that are zero
when it holds, and Levenberg-Marquardt moves the points and radii until they all
are: Gauss-Newton where that converges, damped towards gradient descent where it
does not, which is what stops a half-drawn sketch flying apart on the first step.
Sketches are small, tens of unknowns, so the Jacobian is dense and built by
central differences — one extra pair of evaluations per unknown, in exchange for
not hand-differentiating every constraint, which is where a solver of this kind
usually goes quietly wrong.

Constraints leave directions free — "these two edges are equal" holds anywhere
along a bisector — and a solver is entitled to travel a long way down one of
them, which in practice means adding a relation throws the sketch across the
screen. Two things prevent it. Damping is uniform rather than scaled by each
diagonal, because an unknown no constraint touches has a zero diagonal and would
otherwise be left undamped and singular; damped evenly it simply stays put. And
solving runs twice: first with a weak pull towards where the sketch already was,
which picks the nearest solution out of those available, then without it, from a
starting point that has nowhere far left to go.

Dragging rides on the same two passes. A dragged point contributes a residual
pulling it towards the cursor, which joins the first pass as one more thing to
satisfy; the second pass, with the pull gone, puts the constraints exactly right
again from wherever that landed. A pull is a wish rather than a rule, so what
the constraints cannot grant is dropped instead of approximated: the point slides
along what holds it, or does not move at all. What is being dragged is left out
of the pull towards where the sketch was, since asking a point both to follow the
cursor and to stay put would only water the drag down.

Row-reducing that same Jacobian answers two questions worth asking. Its rank
against the number of unknowns gives the degrees of freedom still loose, so a
sketch can say it is under-constrained; its rank against the number of residuals
gives the constraints that merely repeat others. A contradiction is a different
thing again, and is refused rather than approximated: if the residuals cannot be
driven to zero the node reports how far off it got instead of handing back a
shape that satisfies nothing.

## Previewing a feature

A dialog's preview is the feature itself, built in the graph as soon as its
operands are satisfied: the same nodes, evaluated by the same worker, drawn by
the same viewport. Create stops calling it a preview, and Cancel takes it back
out. Nothing else could be relied on to show what pressing Create would do,
because anything else would be a second implementation of every feature, free
to disagree with the first.

What this costs is bookkeeping, and the bookkeeping is where the care goes.

A change to a number updates the node in place; a change to an operand rebuilds
it, because the wiring is different. Rebuilding on every keystroke would
renumber the graph and re-run the layout under the cursor, so the two cases are
told apart by a signature of the operands alone.

The preview is in the document, which means it can be picked, listed as a
candidate for its own operands, and stepped over by undo. So it is excluded from
the dropdowns and refused when clicked, and undo with a dialog open cancels the
dialog rather than pulling the document out from under it.

The history snapshot is taken once, before the first preview, and forgotten if
the dialog is cancelled — along with restoring the redo that taking it
discarded, because as far as the document is concerned nothing happened.

## Showing what a node made

Most nodes in a finished model have nothing on screen. A profile is replaced by
the body extruded from it, that body by the bore cut through it, that by the
fillet on its edges — the superseding rule that keeps the view uncluttered also
means clicking a node in the middle of a chain shows you nothing.

So a selected node is pinned: the worker draws it even though something later
replaced it, and says which nodes are on screen only because they were asked
for. Those are drawn as ghosts. Violet, because the model is orange and yellow
and the highlights magenta, and a ghost is a different kind of thing.

A ghost usually stands exactly where the body that replaced it stands, which
makes depth testing a coin toss per triangle and looks it. So a ghost neither
tests depth nor writes it: it is a reference laid over the view rather than a
thing in the scene. Its outline takes the same violet, so which is which is
never in doubt.

A whole body is the wrong answer for some nodes. A fillet is responsible for its
rounding, not for the body it handed on, and ghosting the lot says nothing about
what it did. So a fillet and a chamfer record the faces they made: the kernel is
asked what each edge generated, which is exact, where comparing the result
against what went in afterwards would also catch the faces that were merely
trimmed. Those faces travel with the result, the worker matches them against the
faces it meshed, and the view shows those and nothing else — picked out on the
model while the model is still that result, standing alone once something has
replaced it.

The same pinning serves a second purpose. While a dialog picks edges off a body,
its own preview replaces that body — so the body is pinned too, and drawn as its
edges alone rather than faint, because two solid surfaces in the same place is
exactly what the ghost rules are avoiding.

## Dragging a number

Every number a dialog can drag is a length along a direction the model already
has, and the feature decides which: the profile's normal for an extrude,
outward and square to the edge for a fillet or chamfer, into the body for a
shell. A number with no such direction gets no arrow rather than an arbitrary
one.

The drag itself is measured on screen, not in the world. Measuring where the
cursor's ray passes closest to the axis is exact and useless: an axis pointing
near the camera turns a few pixels into tens of millimetres, and that is the
common case, because the edge you are rounding is usually the one facing you.
Projected on screen, such an axis is simply short, so it barely moves — the
right answer, and a stable one. The rate is then floored at what the axis would
give square to the camera, so a drag can never run away faster than a
face-on one.

## From a sketch to a face

A solved sketch is a set of points, not an outline, so the outline has to be
recovered. Lines are walked into closed loops, and each circle is a loop of its
own. The walk is only unambiguous if every point joins exactly two lines, so a
branch or a loose end is reported rather than guessed at — the alternative is
building whichever loop the walk happened to find first and calling it the
profile.

Which loop is material and which is a hole is decided by where they sit. A
loop's depth is how many other loops contain it, tested with a point on its own
boundary — its centre would not do, because the centre of the outer of two
circles about the same point lies inside the inner one too. Even depth bounds
material, odd takes it away, so a ring drawn inside a hole is solid again.
Disjoint outlines become separate faces, and extrude to separate bodies.

Orientation then has to be imposed rather than inherited. A face's outer wire
must run anticlockwise about its normal and its holes the other way, and how a
loop was drawn says nothing about which it is meant to be — you can trace a
rectangle either way round. Getting this wrong does not fail: OpenCASCADE builds
a face that is quietly wrong, and the error shows up as a body of the wrong
volume, several percent out, long after the fact. So each wire's signed area is
measured and the points are reversed to suit the part it plays.

## Ports a node grows for itself

Most node types have a fixed set of ports. A profile cannot: a drawn shape needs
one dimension per corner, and only the node knows how many corners it has. So a
type may declare `expand`, a pure function from the node's own stored inputs to
the extra ports it needs, and `graph.schemaOf(nodeId)` — not the registry — is
what everything reads ports from. The registry still only knows the type's fixed
ports; the node knows the rest.

Three consequences worth stating. A grown port's default is the value the shape
was drawn at, so overriding one corner is a genuine override rather than a
restatement of the whole shape, and the stored point list stays the single
record of what was drawn. Because the inputs decide which ports exist, loading a
document has to expand before it validates: a saved file carries literals for
grown ports, and rejecting them would have made any edited profile unopenable.

And setting one input can take another port away — deleting a sketch dimension
takes its port with it — so the literal that port held is dropped at the same
time. A number for a port that no longer exists means nothing, and left in
place it is worse than nothing: the document still carries it, and the next
attempt to open that document is refused over a value that could not have
affected anything. Loading is lenient about such a literal for the same reason,
because a file that will not open is a worse answer than a number quietly
discarded.

## A body is an output, not a node

For as long as every node made at most one body, a node id named a body well
enough, and the viewport, picking, selection, the extrude's default target and
export were all keyed by one. A split makes two bodies from one node, and each
is a separate thing to click, fillet or hide behind its own consumers. So what
names a body is the node *and* its output port: `BodyKey` in
`src/core/body.ts`, a `node/port` string branded so that passing a bare node
id where a body is meant fails to compile rather than quietly meaning the
node's first output.

What stays per node is what is about the node: a ghost of what it made when it
is selected in the graph, rolling back to it, its eye, its menu. Selecting a
split's node in the graph selects both halves; clicking one half in the view or
in the Structure panel selects that half. An operand remembers which output it
was given, and a node with one body is unaffected, because its first output of
the type wanted is the only one.

Which body a body *is*, through the features that change it, is worked out in
`src/core/bodies.ts`: born where a solid is made from something that is not
one, carried through every node by its first solid input, and named where it
was born.

## Designing by command

`npm run wirecad -- <command>` is wireCAD without the window: the same
nodes evaluated on the same kernel, driven one command at a time, each
printing every body's volume, extent, faces and edges, and `look` draws it
with wireCAD's own viewport in headless Chromium from four directions. It is there so a
model in a terminal — a Claude Code session, in the cloud or not — can build a
design while the owner watches. `publish` commits it to the owner's library
with `git push`, not through GitHub's API, because a cloud session's proxy
lets git push to an attached repository and refuses API writes. wireCAD,
with that design open, checks the library every four seconds and loads a new
version in place, camera kept, unless the owner has unsaved changes. How a
session should go about it is in `docs/agent.md`.

## Where this is going

`docs/editing-the-chain.md` holds the plan for right-click menus, moving a body,
editing a feature after the fact, and looking at the model as it stood at an
earlier node — why those are one piece of work rather than four, and which parts
of it are built.

`docs/product-structure.md` holds the plan for splitting bodies, surface modelling, components,
instances, joints, variants and a library of reusable designs: what separates a
body from a component from an instance, why assemblies built by reaching into
other parts go fragile and what is built instead, and the order of the pieces.

## Known gaps

- A node that makes neither geometry nor a reference to some — a parameter — has
  nothing to show when clicked.
- The origin squares carry no labels, and there is no way to turn them off. Which
  one is which has to be read from how it lies.
- A relation's mark is placed automatically and cannot be dragged. A dimension
  can be, because it has a name to remember the placement against; a relation is
  known only by its position in the constraint list, which shifts as rules come
  and go.
- Two dimensions on the same edge start out on top of each other. They can be
  dragged apart, but nothing spaces them out on its own.
- A dragged dimension is placed where it was dropped and stays there: nothing
  moves it back out of the way when the geometry it measures grows past it.
- Dragging an angle moves its arc in and out but not around: which of the four
  corners it reads is fixed by the two lines' direction.
- Dragging a circle moves it. There is no dragging its rim to change the radius,
  because only points are pulled, not the radius itself: dimension it or type it.
- The graph's layout is one column grid and one set of rules. A group is placed
  as one block, but what is inside it is laid out by the same rules as the rest;
  there is no way to lay out part of the graph differently.
- A sketch measures from one body. The first edge clicked decides which, and
  edges of another body are not offered after that.
- Only an edge's ends, a straight edge's line and a closed edge's centre can be
  measured from. The rim of a bore is not itself something to be tangent to or a
  set distance from, and a curved edge offers its two ends and nothing between.
- An edge of the body is found again by where it sits in the body's bounding
  box, like a fillet's selection. A change that moves it a long way within that
  box, or adds a similar edge next to it, can leave the sketch measuring from
  the wrong one or failing to find it.
- Laying an edge into a sketch and dimensioning to it are two steps to undo.
- Two dimensions sharing a number are parted by deleting one and placing it
  again. There is no unlink that leaves it where it was with a number of its
  own.
- A gap is the distance from one end of a line to the other line. Where the two
  are held parallel that is the gap everywhere; a gap dimension placed on lines
  that merely happen to be parallel adds the rule that keeps them so.
- An extrude's default only tests contact at the two ends of the prism. One
  that lies along a body's side without entering it is not counted as touching,
  so it defaults to a new body rather than a join.
- Sketch entities are lines, circles, arcs and splines; no trimming yet. Apart
  from Tangent at an end, with its weight, a spline takes no relations or
  dimensions of its own — its points take them; two splines cannot be held to
  each other, nor a spline to a circle —
  and a closed one is smooth everywhere except where it starts, which the
  kernel keeps as a vertex. A
  tangent between things that share no end does not say which side of a circle
  a line is on, or whether two circles touch from outside or inside: it keeps
  whichever is nearer as the solver moves, so a drag far enough can carry one
  over to the other.
- Lines may not branch: three meeting at a point is neither an outline nor a
  curve, and is reported rather than partly built.
- One radius per Fillet node and one distance per Chamfer node. Varying the
  amount across edges means a second node, rather than a list of groups in one
  dialog. Chamfers are symmetric; there is no two-distance or distance-and-angle
  form yet.
- No draft, sweep, loft, or patterns yet.
- A surface cuts only as far as it reaches: there is no *Extend* yet to grow
  one past the body it is meant to split.
- *Stitch* sews only within its tolerance (0.01 mm unless set): surfaces
  further apart than that are refused as separate pieces, not bridged.
- While the Stitch dialog is open, what it sews is taken off screen by the
  preview, so a surface already taken is dropped with its × in the dialog,
  not by clicking it again in the view.
- Thicken builds its own walls: the kernel's thickening is not usable in this
  build (see *Thickening a sheet* in `docs/product-structure.md`). A surface
  whose offset changes the shape of its edge — a corner that an offset turns
  into two — is refused, not thickened.
- A surface's back is tinted by a change to the rasteriser's shader, which the
  path tracer does not use. A traced surface is likely to show its front colour
  on both sides; this has not been checked.
- A colour is on screen only. STL has no colour to carry, and STEP's colour
  needs the kernel's XDE document classes, whose binding in this build has
  not been probed; an exported body comes out uncoloured. A colour is one
  colour for the whole body: no finish yet, and no colour per face.
- The Structure panel lists, selects, renames, recolours and exports. Gathering bodies
  into components, and reordering from the list, are still to come.
- A drag never moves a number faster than it would if its arrow were square to
  the camera. Foreshortening has already taken the one-to-one mapping away by
  then; without the floor, an arrow pointing near the camera turns a few pixels
  into tens of millimetres.
- The kernel's own failure reasons do not survive this WebAssembly build, so a
  refused operation reports the likely cause rather than what OpenCASCADE said.
  The same missing piece — `opencascade.js` compiles OpenCASCADE with C++
  exception catching turned off — is why Shell carries a second implementation:
  see *Hollowing a filleted body* below.
- The bundled kernel is the full OpenCASCADE build (14 MB gzipped). A trimmed
  custom build would cut first-load cost substantially.
- Not all geometry is tested under Node yet. The kernel suite
  (`*.kernel.test.ts`) covers extrude and its operations, a drawn and a
  constrained profile, Shell, Fillet and Chamfer on chosen edges, Move, Split
  Body, and what an extrusion would meet, which goes through Face Plane. Offset
  planes, Delete Face and sketches measured from a body's edges are still
  checked only in the browser, which takes minutes. The published glue is an ES module that Node cannot
  load, so the suite runs a CommonJS copy that `src/testing/kernel-setup.ts`
  writes under `node_modules/.cache/` at the start of each run.
