# For the owner to test

What is merged and waiting to be tried lives in GitHub issues labelled
[`to-test`](https://github.com/leftoverjacksons/wireCAD/issues?q=is%3Aissue+is%3Aopen+label%3Ato-test),
one per change: tick a box once it works, comment when it does not, close the
issue when it is done. Changes before pull request 64 are kept together in one
issue.

The reports made here before the issues, and where each stood, are in this
file's git history; all but one were done. The
open one, *a closed rectangle extruded as a surface showed nothing*, could not
be reproduced and is among the Surfaces checks in the older issue.

## Confirmed by the owner

- Copy face as surface works.
- Suppression works, and suppresses what is downstream.
- Exporting one body alone works.
- A body hidden with the eye stays listed in the Structure panel, in italics.
- A surface's back looks right with path tracing on.
- Arcs and splines in a sketch, extruded.
