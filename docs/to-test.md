# For the owner to test

What has been merged and not yet tried by the owner on the hosted site, and
the owner's reports with where each stands. When the owner asks "what should I
test?", this is the answer. Keep it current: add to *To test* when merging
something that can be seen, take items out when the owner has tried them, and
move a report to *Done* once it is merged — with what to look at, under *To
test*.

## To test

### The library: designs in a GitHub repository (this change)

Setting up, once:

- [ ] On GitHub, make a new **private** repository for designs (for example
      `wirecad-library`). It may be empty.
- [ ] Make a fine-grained token (Settings → Developer settings → Personal
      access tokens → Fine-grained): *Only select repositories* → that one;
      *Repository permissions* → *Contents: Read and write*; nothing else.
- [ ] In wireCAD press *Library*, fill in owner, repository and token, and
      connect. It should say nothing is saved yet.

Then:

- [ ] Ctrl+S asks for a name; the toolbar then says *Name v1*. In the
      repository there is the `.json` and a `.png` of the model, in one commit.
- [ ] Change something: the toolbar says *unsaved*. Ctrl+S: *v2*, no dialog.
- [ ] Dragging nodes around in the editor does not mark it unsaved.
- [ ] *New folder*, then a design's ⋯ → *Move to…* that folder; the next
      Ctrl+S saves into the folder. ⋯ → *Versions…* still lists every version.
- [ ] Open an old version: it shows as unsaved, and Ctrl+S makes it the newest.
- [ ] On a second computer (or by editing the file on GitHub), change a design,
      then save it from the first without reopening: it is refused, and *Save as
      a copy…* keeps both.
- [ ] Refresh the page: the design is still the open one, with its version,
      and the library still connected; *Recent* lists what was opened.
- [ ] Rename and delete a design and a folder.

Known limits: components cannot yet be taken from one design into another;
the library is not readable offline; the token is kept in this browser's
storage, so connect only on computers you trust.

### A face picked while editing a Shell is taken (pull request 77)

- [ ] Reopen a Shell built on a Move (or anything), press *pick*, and click
      a face it does not yet open: the face is added. It used to say *That is
      this feature's own preview*, because the body under the shell was not
      put back to click until something else refreshed the view.

### Faces and edges are a list you can add to and take from (pull request 76)

- [ ] **Solid → Fillet**, click two edges: each is listed under *Edges*,
      numbered, with a ×. × drops one; clicking an edge already in the list
      drops it too, including the one you clicked last (the radius arrow
      stands on it, and used to swallow that click).
- [ ] Press *picking…* to stop, then *pick* again and click another edge:
      it is added to the list rather than starting over.
- [ ] Point at an entry in the list: its edge lights in the view.
- [ ] Reopen the fillet (right-click → Edit): its edges are listed and lit.
      Press *pick*, add an edge, drop another; the model follows as you go.
      *Done* keeps the new set, *Cancel* puts the old one back.
- [ ] The same for **Shell**'s open faces, new and reopened. Dropping every
      face and pressing *Done* is refused with *Pick at least one face*.
- [ ] A fillet whose list is out as an Edge Selection node (*expand* on the
      node): editing it in the dialog changes that node's list.
- [ ] While editing, clicking a different body is refused: what the feature
      is built on is still rewired in the graph.

### A body operand lights whole bodies (pull request 75)

- [ ] **Solid → Union** with the plate selected: the plate is tinted cyan all
      over, as the dialog's base. Move the pointer over a block: the whole
      block lights cyan, not the face under the pointer.
- [ ] Click the block: no face lights. The preview then stands in for the
      plate and the block; hovering it lights nothing, since a click there is
      refused.
- [ ] The same in Cut, Intersect, Split Body's *Body*, Mirror's *Body* and an
      Extrude's *Target*. Thicken, and Mirror's *Faces*, still light the
      face, which is what they take.
- [ ] An ordinary click with no dialog up still selects as before.

### Rolling back is a strict timeline (pull request 74)

- [ ] Build a plate, then a boss, then union the boss onto the plate, then a
      separate block somewhere else. *Roll back to here* on the boss: the
      plate and the boss are solid; the union and the separate block are
      outlines; the Structure panel lists the plate and the boss; in the
      graph, the union and the block are dimmed.
- [ ] Roll back to the plate: only the plate is solid and listed.
- [ ] Rolled back to the boss, start a sketch on a face and extrude it: the
      sketch is on screen while you draw, and afterwards rolling back to the
      boss again shows the new extrude as an outline, rolling back to the
      extrude shows plate, boss and extrude, with the separate block still an
      outline (it was made later).
- [ ] Rolled back, start a sketch and finish it empty: the view stays rolled
      back where it was.

### A plane lying in a face no longer streaks it (pull request 72)

- [ ] A 60 × 40 × 10 plate with three 10 mm blocks standing on it, each
      sketched on an Offset Plane of 10, unioned on: the plate's top face is
      one even orange. It used to have a lavender wedge across it, from the
      blocks to the near edge.
- [ ] Orbit low over that face, nearly edge on: still even. The plane still
      shows lavender beyond the plate and over its sides, which lie behind it.
- [ ] Hover or pick such a plane in a dialog asking for one: it lights pink
      beyond the face; on the face itself the face's own colour stays.

### Union with several tools, and the structure rolled back (pull request 71)

- [ ] **Solid → Union**: pick the base, then click several bodies one after
      another; each is listed under *Tools* with a × to drop it. One Union
      node results, with a free *Tool* slot below the last wired.
- [ ] Cut and Intersect take several tools the same way.
- [ ] A document saved before this, with a single-tool Union, opens unchanged.
- [ ] *Roll back to here* on a node: the Structure panel lists the bodies
      drawn solid in the view — not those built later — and goes back to
      the full list on *Return to now*.

### Mirror and Mid Plane (pull request 70)

- [ ] **Solid → Mid Plane**, click two opposite faces of a block (or a face
      and a plane from the *Second* list): the plane appears halfway between,
      drawn through the block.
- [ ] Two sloping faces that meet (a wedge or a chamfer's two sides): the mid
      plane is the plane of symmetry, not the one square to it.
- [ ] **Solid → Mirror** with a block selected, then click one of its faces as
      the mirror plane: the image appears beyond that face before Create, and
      the block stays.
- [ ] Switch *Operation* to **Join**: one body twice as long, with no line
      across where the two met, listed under the block's name.
- [ ] Mirror in the Mid Plane made above: *Join* gives back the same block.
- [ ] Mirror a surface (an Extrude Surface): the image is a surface; *Join*
      sews it on where it meets the original.
- [ ] Press *pick* on *Faces*, click two faces of a block: the chip says
      *2 faces*, and the mirrored surface appears without the copied faces
      showing on the block.
- [ ] Split Body: after choosing a plane, the next click no longer arms
      *Surface* (it used to, and a stray click then set both).

### Avatars (pull request 69)

- [ ] Right-click a Number → *Create avatar*: a dashed copy named *↪ <name>*
      appears beside it, showing the value but not letting you type in it,
      and with no input port to drag.
- [ ] Drag the avatar somewhere far off and wire its *Result* into a feature's
      dimension. No wire crosses the graph from the parameter; select either
      and a faint dashed line shows where the other is.
- [ ] Move the sidebar slider: the feature follows through the avatar.
- [ ] Double-click the avatar's name: the parameter is selected and scrolled to.
- [ ] Delete the parameter: its avatars go too, and Ctrl+Z brings all back.

### Adding a Number from the graph (pull request 68)

- [ ] Right-click empty space in the node editor: an *Add node* menu offers
      Number and the arithmetic nodes. Choosing one puts it where you clicked.
- [ ] A Number opens straight into its name; type one and press Enter, and
      it appears under *Parameters* with a slider. Escape leaves it unnamed,
      which is not a parameter.
- [ ] Wire its *Result* into a dimension (an extrude's *Distance*), then drag
      the slider: the model follows.
- [ ] The same in a popped-out editor (*Pop out* / *Window*).

### Stitch (pull request 67)

- [ ] **Surface → Stitch**, then click surfaces in the view one after
      another: each is listed in the dialog with a × to drop it. Clicking a
      face of a solid copies it off first, as for Thicken.
- [ ] The sewn result shows before Create, in place of what it sews. Sheets
      that close up become a solid (*Body*); otherwise it stays a *Surface*.
      The node's *Closed* output says which.
- [ ] In the graph, wiring the last *Surface* slot adds another, so there is
      always a free one; unwiring the last takes the spare away again.
- [ ] Something it should refuse: surfaces that do not meet say how many
      separate pieces they make, and a solid wired in says it is a solid.
- [ ] Thicken the open result: it thickens as one surface.

### Thicken (pull request 66)

- [ ] **Surface → Thicken** with a surface selected: the dialog takes it, and
      the solid shows before Create. *Front*, *Back* and *Both sides* grow it
      on the coloured side, the cool side, or half each way.
- [ ] With a solid selected, the dialog waits; clicking a face of it copies
      the face off and thickens that, into a plate standing on the face.
- [ ] The thickened surface is listed once in the Structure panel, as a
      *Body*, under the surface's name and colour.
- [ ] Fillet, cut or union the result: it is an ordinary solid.
- [ ] Something it should refuse: a curved surface thickened inward by more
      than its radius says so in the node, rather than making a wrong solid.

### A message in the node editor's corner stays up its full time (pull request 65)

- [ ] Pick Body profile and Bore (one inside a group, one outside), press
      Ctrl+G, then within two seconds pick a set that skips a node and press
      Ctrl+G again. The second refusal stays up about two seconds, rather
      than giving way to the zoom readout when the first one's time runs out.

### A body's colour (pull request 64)

- [ ] The round swatch on a body's row in the Structure panel opens the
      colour picker; the body changes colour as you drag in it.
- [ ] *Colour…* is also in the body's right-click menu, in the view and in
      the Structure panel; *Default colour* there puts it back.
- [ ] Fillet or move the coloured body: it keeps the colour. Split it: both
      halves start that colour, and each can then be given its own.
- [ ] The node the body was born at shows a dot of its colour in the graph.
- [ ] With path tracing on, the traced body is the colour picked. Only the
      rasterised view has been checked here.
- [ ] A whole session in the picker is one Undo.

### Hide, then Show, no longer pins a body (this change)

- [ ] Hide a body from its right-click menu (node or Structure panel), Show it
      again, then Move it: only the moved body is on screen. A file saved
      before this change may still have a body pinned "shown"; its menu's
      *Draw automatically* hands it back.

### The pop-out floats (this change)

- [ ] In Edge, **Pop out** opens a floating window: a thin title bar, no
      address bar, and it stays in front of the main window when that is
      clicked. Drag it to the other monitor and resize it; close it and pop it
      out again to see whether it comes back where it was left. How large it
      may be made has not been seen here.
- [ ] **Window**, beside it, opens the ordinary window as before, which can be
      maximised.
- [ ] Its "back to tab" button docks the editor.

### Grid toggle (this change)

- [ ] The grid button (top right, between Edges and Path tracing) takes the
      ground grid away and brings it back; a reload remembers which.

### Hiding a plane (this change)

- [ ] An **Offset Plane** (or any plane the design makes) has an eye in its
      node header, and **Hide** / **Show** in its right-click menu. Hidden, it
      is no longer drawn across the model; **Draw automatically** brings it
      back. A Face Plane has none: it is never drawn, the face stands for it.

### The node editor in its own window (pull request 57)

- [ ] **Pop out**, top right of the node editor: it opens in a window of its
      own, the view takes the whole height, and **Dock** (or closing the
      window) puts it back. A blocked pop-up says so in the status line.
- [ ] In the popped-out editor: select, drag a wire, right-click, Delete,
      Ctrl+Z / Ctrl+S. All of it should reach the model in the main window.
- [ ] With the main window minimised, the graph should still glide when it
      re-lays itself out.
- [ ] SpaceMouse with the cursor over the popped-out editor: the driver's wheel
      events should not zoom it. Untested with a device.

### Split Body by a plane (pull request 37)

- [ ] Click each half of a split: only that half highlights, in the view and in
      the Structure panel. Selecting the split's node in the graph highlights
      both, and clicking one half then puts up no faint copy of the other.
- [ ] Fillet one half, Move the other: only that half moves.
- [ ] A plane that misses the block: the split turns red and says why.
- [ ] Undo and redo through a split; save, reload, open the file. Not yet tried
      by hand anywhere.

### The Structure panel (pull request 37)

- [ ] A block filleted and bored is still listed under its first name.
- [ ] With Move waiting for a body, clicking a row fills it in.

### Surfaces (pull request 40)

- [ ] A sketch of lines that stops short, ended with Enter or Escape, is not an
      error, and Extrude offers **New surface (auto)** with a reason.
- [ ] Orbit round a surface: orange in front, grey-blue behind. The same curve
      drawn the other way round faces the other way.
- [ ] A closed rectangle with **New surface** chosen in Extrude's Operation (the
      last entry) is an open tube. The owner did not see one at first; it works
      here, so it is worth trying again to see what was different.
- [ ] A rectangle plus a separate line, extruded as **New body**, is a solid with
      no sheet off the line.
- [ ] Fillet or Shell on a surface refuses, saying it is a surface.
- [ ] Copy face as surface on a **curved** face, the inside of a bore. Only
      flat faces have been tried.
- [ ] STL with a surface selected refuses; STEP includes it, and opens in another
      CAD program.

### Split Body by a surface (pull request 41)

- [ ] A block and a sheet reaching past it on every side: Split Body, Surface
      chosen from the list or by clicking the sheet. The sheet stays on screen.
- [ ] An L-shaped sheet cutting a corner off: the corner is the back, the
      L-shaped rest the front.
- [ ] A sheet that stops inside the block is refused with a reason.
- [ ] With no plane or surface chosen, the block stays on screen and Create says
      to choose one.

### Fixes from the owner's reports (this change)

- [ ] **Offset Surface** on a solid: select the block, press Offset Surface, then
      click a face of it. The face is copied off and offset; the graph shows a
      Copy Face node feeding the Offset Surface.
- [ ] **Right-click menus** no longer open the browser's menu over them
      (Windows).
- [ ] An **Extrude's Operation** on its node in the graph shows what the dialog
      chose — New surface, or the Cut or Join it picked by itself — rather than
      New body.

### Concentric with the body (this change)

- [ ] In a sketch on a face, pick a drawn circle and the rim of a bore (Select,
      click one then the other), then Concentric: the circle moves onto the
      bore and stays there when the bore moves.

### Four small reports (this change)

- [ ] The **Surface tab**: Extrude Surface on a closed rectangle makes an open
      tube without choosing anything; Offset Surface lives here now.
- [ ] A **plane inside a body**: select an offset plane that runs through a
      block, or give one to Split Body. It spans the block, and the part inside
      shows faintly through it, with a dashed edge.
- [ ] **Export** from right-click menus: a node in the graph (every body it
      makes), a body in the view (that body), a row in the Structure panel, and
      the panel around the rows (the whole design). The STL and STEP buttons at
      the top are gone.
- [ ] **Remove from group** in a node's menu: offered for the first or last node
      of a group's chain, refused with a reason for one in the middle.

### Suppression and Shell (this change)

- [ ] Suppress a feature that something is built on (the starter's Body): the
      nodes it turns off are dimmed with an **off** chip, the wires to them are
      dashed, and the suppressed node says "turns off N". Click **off** to go to
      the node that did it.
- [ ] **Shell** with several open faces: click the top, then a side, then
      Create — a box open at both. Clicking a picked face again takes it out.

### Naming bodies (this change)

- [ ] Split Body's dialog has a Front name and a Back name: the halves are
      listed in the Structure panel by those names.
- [ ] Double-click a row in the Structure panel to rename a body; Enter keeps
      it, Escape puts it back. For a body that is not half of a split, the node
      that made it is renamed too.

### Arcs in sketches (this change)

- [ ] The **Arc** tool: click where it starts, where it ends, then a point it
      bends through. Its ends join lines already drawn.
- [ ] A line and an arc over it, extruded: a half disc. Two lines and two arcs:
      a slot.
- [ ] **Dimension** an arc for its radius, and type a new number: the arc
      follows.
- [ ] **Concentric** with an arc and a circle, or an arc and a bore's rim.
- [ ] Drag an arc, and delete one.

### Tangent in sketches (this change)

- [ ] Draw a line, then an arc on from its end bending a little wrong. Select
      both, then **Tangent**: the join turns smooth, and a small ring on a bar
      marks it.
- [ ] A slot drawn roughly, its four joins made tangent and its two radii
      dimensioned: the straight sides swing onto the arcs.
- [ ] Tangent between a line and a circle that share nothing: the circle comes
      to rest on the line. Two circles drawn apart touch from outside; one drawn
      inside another touches from inside.
- [ ] Lines in a sketch are bright again while it is being edited. Since the
      change that made highlights tints, the sketch's own dark edges had been
      painted over them.

### Splines in sketches (this change)

- [ ] The **Spline** tool: click four points round the origin, then the first
      again. The preview closes as the cursor comes back to it; the result is a
      smooth closed outline that extrudes into a solid.
- [ ] An open spline: click three or four points, Enter. Then a line from its
      last point back to its first: a closed outline, extruded as a solid.
- [ ] Drag one of a spline's points: the curve follows. Delete the spline.
- [ ] A spline extruded as **New surface**: one smooth sheet, with no seams
      across it.
- [ ] Shell a body extruded from a closed spline.

### A spline's end held tangent (pull request 55)

- [ ] Draw an arc, then a spline starting on one of its ends. Pick both,
      **Tangent**: the spline leaves the arc carrying on round it, with no
      corner. Your report, from before: it now becomes tangent.
- [ ] The rule's row reads *Tangent E…–E…, weight* with a box holding 1, and
      the sketch node has a **weight1** port. Make it 3: the spline holds the
      arc's direction further before turning. Wire a Number into the port; it
      follows that too.
- [ ] A line along the bottom and a spline over the top from one end to the
      other. Pick both, **Tangent**: one end is held. Pick both and
      **Tangent** again: the other end, with its own weight. A third time:
      "both ends … held already".
- [ ] Drag a point of the spline, or the far end of the line: the held end
      stays smooth.
- [ ] A weight of 0 turns the sketch red, saying the weight has to be more
      than 0.
- [ ] Delete the line: the rule goes with it, and so does its port.

### Edge and face lists kept on the feature (pull request 54)

- [ ] **Fillet** or **Chamfer** some edges: no *Edge Selection* node appears.
      The fillet's node has an *Edges* row reading "3 edges" (or however many)
      and an **expand** button.
- [ ] **expand** brings the list out as a node named "3 edges", wired into
      that row, and the button reads **fold**. Selecting that node lights the
      edges on the body. **fold** takes the node away; the fillet is unchanged.
- [ ] With the list out, wire it into a Chamfer as well: **fold** is greyed,
      and hovering it says the node feeds another input.
- [ ] **Shell** with two open faces: one *Open faces* row reading "2 faces",
      in place of the four number rows it had. Expand and fold it the same way.
- [ ] Open a file saved before this change: its Edge Selection nodes are gone,
      folded into the fillets and chamfers they fed (any wired into two
      features stay as they are).

### A node per piece of a split (pull request 53)

- [ ] **Split Body** a block: the graph shows a *Front* and a *Back* node after
      the split, each with its own eye, and the Split Body node has none. The
      Structure panel lists *Front* and *Back*.
- [ ] Your report: Move the front, then hide the front (its eye, or its row's
      menu) and show it again. The moved front comes back, not the one from
      before the Move.
- [ ] Names typed in Split Body's dialog name the two nodes. Renaming a row,
      or a node's title, renames the other. Reopening the split with Edit shows
      the names.
- [ ] Fillet, Move or Shell one piece: only that piece changes.
- [ ] Delete the Split Body node: its pieces go with it, and what was built on
      the front is built on the whole block, as when the split is suppressed.
- [ ] Open a file saved before this change with a split in it: it gains its
      Front and Back nodes, keeping the names it had.

### Picking in the view (pull request 52)

- [ ] An **Offset Plane** stays drawn after it is made, with nothing selected,
      laid across the bodies like the plane Split Body showed before. A plane
      made from a face (sketching on a face) is not drawn: the face stands for
      it.
- [ ] **Split Body**, **Create Sketch** and **Offset Plane**: with the Plane
      row waiting, click the drawn plane. It is taken, even where it lies over
      the body. With nothing asking for a plane, a click on the body through
      the plane selects the body; the plane is clicked where it reaches past.
- [ ] **Extrude Surface** on a sketch of lines that closes nothing: click one
      of its lines in the view. It lights under the pointer and is taken.
- [ ] **Extrude** with the Profile row waiting: sketches already extruded come
      back faintly, and clicking one (even inside the body it made) takes it.
      They go again when the dialog closes.
- [ ] Right-click a row in the **Structure panel**: Hide, then right-click it
      again: Show.
- [ ] In a sketch, pick a spline and a **circle**, then **Tangent**: the hint
      says why not, and flashes so it is seen. (A spline and an arc now work;
      see below.)

### Spot checks after pull request 37

That change touched how every body on screen is identified. The suites cover
these, but a quick pass by hand is cheap:

- [ ] Picking edges for a fillet or chamfer.
- [ ] Sketch on a face; Delete face.
- [ ] An extrude's automatic Cut or Join target.
- [ ] Roll back; reopening a feature with Edit.
- [ ] The SpaceMouse, which no test here has a real one for.

## Reports, and where they stand

Reported by the owner, in the order they came. "Next" is a proposal, not a
decision.

| Report | Kind | Where it stands |
|---|---|---|
| Offset Surface always errors; expected it to copy a face off a solid and offset that | bug in the design | **Done** (this change): clicking a face of a solid copies it off first |
| Right-click opens the browser's own menu over ours | bug | **Done** (this change) |
| (found while looking) An Extrude node's Operation showed New body after the dialog chose otherwise | bug, older than surfaces | **Done** (this change) |
| A closed rectangle extruded as a surface showed nothing | could not reproduce | Works here; to try again (above) |
| A Surface tab in the toolbar; a closed rectangle could be a solid or a surface | feature | **Done** (this change): a Surface tab with Extrude Surface and Offset Surface; Thicken, Stitch and Trim will join it |
| Sketches have no arcs or curves | feature | **Done**: arcs, Tangent (pull request 48), splines (this change) |
| (found while looking) Lines being drawn in a sketch were dark, hidden under the sketch's own edges | bug, from the change that made highlights tints | **Done** (this change) |
| Shell should accept several faces to leave open | feature | **Done** (this change) |
| Concentric: cannot pick existing geometry on the model to constrain a circle to | bug | **Done** (this change): a round edge comes in as its centre point, and Concentric only took two circles; it now takes a circle and a point |
| A plane should be visible inside the model (an offset plane buried in a body) | feature | **Done** (this change): drawn across the bodies, and faintly through them where hidden |
| Suppression: show which nodes it turns off downstream, and which node does it | feature | **Done** (this change): an *off* chip naming the cause, dashed wires, a count on the cause |
| Export from a right-click menu (Structure row, node), not the buttons at the top | feature | **Done** (this change) |
| Split Body's dialog should let the pieces be named | feature | **Done** (this change), with renaming from the Structure panel |
| A node at the start of a chain in a group: *Remove from group* in its menu | feature | **Done** (this change): the end of the chain can go too, never the middle |
| A constructed plane (Offset Plane) is not seen in the view after it is made, nor when Split Body asks for one; only the list offers it | bug in the design | **Done** (pull request 52): every plane the design makes is drawn, and clickable wherever a plane is asked for |
| Extrude Surface: the sketch could not be clicked in the view, only chosen from the list | bug in the design | **Done** (pull request 52): asked for a profile, every sketch is on screen and clickable by region or line |
| A body hidden in the Structure panel: Hide and Show should be in its right-click menu there too | feature | **Done** (pull request 52) |
| Split, Move the top half, hide the split, show it again: the unmoved top comes back | bug | **Done** (pull request 53): each piece is hidden and shown by itself, and the split has nothing of its own to show |
| A split should make a node per piece, so each piece can be shown, hidden and worked on by itself | design | **Done** (pull request 53) |
| Edge-list nodes feeding Fillet and Chamfer are clutter: fold them into the feature node, with an expand button to bring them out | design | **Done** (pull request 54): the list is a row on the feature node, with *expand* and *fold*; Shell's open faces too |
| A spline made tangent to an arc did not become tangent | feature | **Done** (pull request 55): a spline's end held tangent to a line or arc it shares the end with, with a weight per end for how far it holds that direction |
| A Move worked, but the body as it was before stayed on screen | bug | **Done** (this change): Hide then Show from a menu had pinned the body "shown", which a later feature cannot replace; a menu now pins only what goes against the automatic rule |
| (found while looking) A plate with blocks unioned on drew a dark wedge across its top | bug, older than Union's several tools | **Done** (this change): an offset plane lying in the face tied with it in the depth test, triangle by triangle; planes are now pushed behind a face they lie in |

## Confirmed by the owner

- Copy face as surface works.
- Suppression works, and suppresses what is downstream.
- Exporting one body alone works.
- A body hidden with the eye stays listed in the Structure panel, in italics.
- A surface's back looks right with path tracing on.
- Arcs and splines in a sketch, extruded.
