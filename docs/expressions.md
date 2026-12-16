# Expressions

A design note, written before building and now built (`src/core/expression.ts`,
`src/core/formulas.ts`, `math.expression` in `src/nodes/math.ts`). What it
settles is marked **Decided**; what is still open is marked **Open**. One
detail settled while building: an expression's avatars are placed to its
left, and pinned when it is pinned, since the layout no longer pulls an
avatar toward its parameter.

## The problem

A parameter is a labelled Number. Anything that is the parameter itself can be
wired to it, through an avatar where the wire would otherwise cross the graph.
Anything *derived* from it cannot, short of a chain of Add and Multiply nodes:
a lid that fits over a tray with clearance `c` needs `94 + 2c`, `58 + 2c`,
`−c`, `98 + 2c`, `3 + c` and `5 + c`, which is about a dozen arithmetic nodes
for one parameter. In practice nobody builds them, so the clearance is typed
into six places, and a test print that says "a little tighter" means finding
all six.

Every other CAD program answers this with a formula typed into the feature's
own field. That hides the dependency inside the feature, which is the opposite
of what wireCAD is for: exposing what drives what, so a part (plastics above
all) can keep changing as it is built, without being rebuilt.

## The shape

**Decided.** Three kinds of node, left to right:

```
 Parameters            Expression                       Feature
 ┌───────────────┐     ┌──────────────────────────┐     ┌──────────────────┐
 │ width      94 │     │ width + 2*clearance      │     │ Extrude          │
 │ clearance 0.2 │  ┄┄ │ ◂ width     (avatar)     │ ──▸ │ ▸ distance       │
 └───────────────┘     │ ◂ clearance (avatar)     │     └──────────────────┘
                       │                 = 94.4 ▸ │
                       └──────────────────────────┘
```

- **Parameters are declared early**, together: labelled Numbers, in one place
  (a group named *Parameters* by convention). That is the convention for a
  person and for a model building by command alike.
- **An Expression node** (`math.expression`) holds one formula and puts out one
  number. A feature's input is wired from it as from any Number. The formula
  does not live in the feature.
- **Each name in the formula is a port** on the Expression node, grown from the
  formula as a profile grows ports from its shape (`expand`, see *Ports a node
  grows for itself* in the README). Remove the name from the formula and the
  port goes.
- **Typing a parameter's name links it.** When a name in the formula matches a
  parameter, an avatar of that parameter is made beside the Expression node
  and wired into the name's port: a short visible feeder wire, and the long
  link to the parameter hidden as avatars already hide it. Nobody wires it by
  hand, and the dependency is still a real edge that evaluation, caching,
  undo, groups and the layout all see.
- **A name that is not a parameter** leaves an open port. It can be wired from
  anything that puts out a number, a feature's dimension included (every
  numeric input is also an output), which is what Grasshopper's Expression
  component does. Until it is wired the node reports which names have nothing
  behind them.

## Settled details

- **Names.** **Decided.** A parameter's name in a formula is its label written
  as an identifier: lower case, spaces and dashes as `_` (*Lid clearance* →
  `lid_clearance`). Two parameters whose labels give the same identifier are
  refused when the second is named.
- **Renaming a parameter** rewrites every formula that uses it, in the same
  undo step. The edge, not the text, is what links them; the text follows it.
- **Deleting a parameter** that formulas use is shown in its menu as a cost,
  like everything else deleting would take with it. Its avatars go, as now,
  and each formula that used it reports the name as unlinked rather than
  silently becoming zero.
- **The language.** **Decided.** Numbers; `+ − * / ^`; brackets; unary minus;
  `min max abs sqrt round floor ceil`; `sin cos tan` and their inverses in
  degrees, since every angle in wireCAD is in degrees; `pi`. No units: lengths
  are millimetres. Parsed by a small parser of our own, never `eval`: a
  formula arrives in a saved file or from a model, and must not be able to do
  anything but arithmetic.
- **Errors** are the node's error, as for any node: a parse error with where
  it is, division by zero, an unlinked name, a result that is not a finite
  number.
- **By command.** `wirecad add math.expression formula="width + 2*clearance"`
  links its parameters exactly as the editor does: the linking lives in
  `src/core`, not in the editor, so both use one function.
- **The node shows** its formula and, on its output, the value it gave.
  Double-clicking the formula edits it in place; names complete from the
  parameters as they are typed.

## Practice

What building the Screw tray twice taught (the rules are in `docs/agent.md`,
*Parameters, geometry and groups*):

- **Expressions multiply feeders.** Each expression has an avatar per name it
  uses, so twelve parameters used across sixteen expressions made 31 avatars,
  *Lid clearance* six times. Fewer parameters and fewer expressions is the
  cure, not a different drawing of avatars.
- **Most of the excess was placement.** Positions worked out by formula
  (*Lid at u*, *Recess at v*) are what geometry should say. Shell, face
  planes and Move replaced seven expressions in the tray.
- **Groups make the result readable.** Parameters rolled up, a frame per
  part, and the graph reads as the part's structure.
- **A value must not move the graph.** Dragging a slider laid the graph out
  again on every step, and since a plan starts from where nodes are, it moved
  them. The layout now replans on a value change only when the node's ports
  changed (a formula, a grown port).

- **An expression's result is a value like a parameter's.** Named, it is read
  by name in other formulas and has avatars, so expressions can live in a
  *Derived* group beside *Parameters* and the parts hold only features and
  the avatars that feed them. Built after the second tray, at the owner's
  suggestion.

## Open

- **Does a parameter's name need the group?** A model working by command, or a
  person, could equally declare parameters anywhere. Whether wireCAD should
  put a new parameter in the *Parameters* group, or only document the
  convention, is open; documenting it costs nothing to change later.
- **Add, Subtract, Multiply, Divide** stay for documents that use them. Whether
  the right-click menu keeps offering them once Expression exists is open.
- **Sketch dimensions** already name their numbers and can be wired from a
  Number; nothing here changes that, and whether a sketch dimension should
  accept a formula directly is deliberately left out.
- **Several outputs** from one Expression node (`a = …; b = …`) would fold
  related values into one node; one output is simpler and is where to start.

## Building it

1. The parser and evaluator, pure, with unit tests (`src/core/expression.ts`).
2. `math.expression`: its `expand` from the formula, its evaluation.
3. Linking in `src/core`: make, keep and remove the feeder avatars as a
   formula changes; rename and delete of parameters. Unit tests on the graph.
4. The editor: the formula field, completion, the node's display.
5. `wirecad`: nothing new beyond the shared linking; `docs/agent.md` says to
   declare parameters first and drive features through expressions.
6. A browser suite: type a formula, see the feeders appear, change a
   parameter, see the feature follow; rename and delete a parameter.
