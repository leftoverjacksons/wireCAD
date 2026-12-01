# Reusing earlier frames in the path tracer

Status: stages 1–4 built (`src/history.ts`), stages 2–4 behind `?reuse=1`; stage 5 proposed.

## Where it stands

`src/path-tracing.ts` traces only while the view is still. Any camera or model
change discards every sample, and the rasteriser stands in until the view has
been still for four frames and enough new samples have accumulated (fully
opaque at 10). Convergence comes from accumulating in place, and the smoothing
filter makes the early samples look clean.

Real-time path tracers in games do the opposite. They trace one or two samples
per pixel every frame, moving or not, and carry each pixel's history forward
by reprojecting it into the new view. A pixel that stays visible keeps its
accumulated samples through a camera move. Only pixels newly revealed start
from nothing.

## What reuse needs

For each pixel of the new frame:

1. **Where it is in the world.** From the bodies' depth, which the raster pass
   already writes, through the inverse of this frame's view-projection. With
   an orthographic camera this is a linear map: no perspective divide to get
   wrong.
2. **Where that point was on screen last frame.** The same world point through
   last frame's view-projection. Bodies do not move between solves (Move
   regenerates them), so camera motion is the only motion.
3. **Whether it is the same surface.** Compare the depth and normal stored with
   the history at that spot with what this frame expects there. A mismatch
   means newly revealed: discard the history. Without this check, a body
   sliding past leaves a smeared ghost of itself.
4. **A blend.** `history × (1 − α) + fresh × α`, with α = 1 / (n + 1) for a
   pixel holding n samples. While still, that is the exact running mean, the
   same as today. While moving, n is capped (around 16–32) so that lighting
   which changes with the view, such as reflections, does not lag behind.

The tracer supplies the fresh sample. `WebGLPathTracer` with 1×1 tiles renders
one full sample per `renderSample()`. Resetting it each frame gives a 1-sample
image at the current camera. Its noise seed advances across resets
(`stableNoise` is false), so successive frames give independent samples, which
is what makes the mean converge.

Our own buffers:

- **History colour**: two float RGBA targets, ping-ponged. Alpha holds n.
- **History depth and normal**, from the frame the history was made in, for
  the check in step 3.
- **A G-buffer for this frame**: the bodies' depth and normal, written by one
  extra raster pass. That costs little: the bodies are drawn already, and CAD
  meshes are small.

After accumulation, the existing edge-preserving filter smooths the result.
It should filter harder where n is small, such as newly revealed pixels and
the first frames of a move, and fade out as n grows. That is a crude version
of what games do with per-pixel variance.

## Costs and risks

- **The trade-off: moving costs GPU time.** Today a moving view costs one
  raster frame. With reuse, every moving frame also traces one sample at full
  resolution. For CAD-sized models on a discrete GPU that should be a few
  milliseconds; on integrated graphics it may halve the frame rate.
  Mitigation: trace at half resolution while moving, then upsample.
- **Ghosting** when the history check is too lenient. Smearing when n is
  capped too high.
- **Model changes** (dragging a dimension) regenerate geometry on every
  solve. The history check in step 3 should keep pixels whose surface did not
  move. Otherwise, reset on each change, as today.
- **Untestable speed here.** SwiftShader takes most of a second per sample at
  1280×800, so a moving traced view cannot be judged in this container. The
  owner's GPU is the benchmark. What can be tested here is correctness:
  reprojection error, history rejection, no ghost trail behind a moved body,
  and convergence equal to today's while still.

## Stages

Each stage merges on its own, and none makes the still view worse.

1. **Own the accumulation.** *Done.* Fresh 1-sample frames, accumulated in
   our buffer, still views only. The tracer keeps its 2×2 tiles: a sample
   takes four frames, is blended in at 1/(n + 1) with the tracer's own
   alpha-weighted formula, and the tracer is reset. At 64 samples the faces
   measure within 2–5 levels of the tracer's own accumulation (lower on
   every face, but inside the ±5 spread between two runs of the unchanged
   tracer), and the image is as smooth, so the seed does advance across
   resets. n is one number for the whole image; stage 2 needs it per pixel.
2. **Reproject on camera moves.** *Done, behind `?reuse=1`.* The history holds
   colour, plus world position and n per pixel. A position pass draws the
   bodies' world positions for the current view. A pixel keeps its history if
   its position, put through last frame's view-projection, lands within three
   pixel widths of the remembered surface. When nothing moved, the check is
   skipped, so the still view converges exactly as before. While moving, the
   tracer renders one whole sample a frame (1×1 tiles) and n is capped at 16.
   Each pixel fades in by its own n. In SwiftShader, a pixel on the block
   held 17 samples straight after an orbit, and a pixel the block panned
   away from dropped to coverage 0: no ghost.

   The bug on the way: the viewport has its camera on the bodies' own layer
   when the tracer runs, and the stand-ins are on the default one. The
   position pass drew nothing, so every pixel looked newly revealed and no
   history survived a move.
   **Corrections, after the owner tried it on a real GPU.** They saw smearing,
   patches and trails at edges while moving, and an old image left over the
   model.
   - The old image was a converged view that stopped tracing and was never
     replaced after a move. Fixed by `History.cameraMoved`, with a check in
     `verify:trace`.
   - The smearing came from the three-pixel match, which let one face of a
     body take the history of the face beside it. The match now also
     requires the same facing (cosine at least 0.9), at 1.5 pixel widths.
   - History is read from four bilinear texels, each tested on its own,
     rather than the nearest one, whose half-pixel errors piled up over a
     move.
   - The traced image is clipped to where the bodies are under the pixel's
     centre now, so coverage carried from an old outline cannot trail.
   - In SwiftShader, a scripted fast orbit came out visibly less grainy. It
     did not reproduce the owner's outline trails even on the old code, so
     those fixes are unconfirmed until tried on a GPU.
   - The owner's next moving frame showed frayed, speckled bands along the
     fillets and the sides of a boss. A map of which pixels restarted
     during an orbit found two of my own causes. First, a pixel beside an
     edge, with some of its four texels on the next face, needed half the
     weight to pass and restarted every frame: a dotted line along every
     crease and rim. It now keeps whichever texels pass. Second, the match
     measured straight-line distance, which a steep face fails a texel
     over; it now measures distance off the surface's own plane, with a
     loose bound of six times that in a straight line. On a boss model the
     pixels restarted by a stepped orbit went from 14.7% to 10.5% of the
     model. What remains is surface the orbit uncovered, and the speckle on
     the boss's side is gone by screenshot.
3. **Filter by history length.** *Done.* The display pass averages a pixel
   with its neighbours on the same surface: the same facing, and the same
   plane to within 1.5 pixel widths. The radius is 4 pixels at one sample
   and shrinks with the square root of n, so a converged view is untouched.
   On the same fast orbit, neighbour-to-neighbour variation on the model
   fell from 8.12 to 4.32. It was 9.75 before any of these changes.
4. **Half-resolution tracing while moving.** *Done.* While the view moves,
   the tracer renders at half size on each side (`renderScale` 0.5); once
   settled, full size again. The history enlarges the fresh sample itself:
   the tracer's target is nearest-filtered, which would arrive as 2×2
   blocks. It blends the four texels around each pixel by coverage, counting
   only those whose centre, looked up in the full-size position and normal
   buffers, is on this pixel's surface. At full size this is the one texel
   under the pixel, so a still view is unchanged. In SwiftShader, frames
   while orbiting a boss model went from 1.24 to 2.31 a second (1.9×, not
   4×, because the raster, history and buffer passes stay full size).

   **Open: a dark crescent along a moving outline.** On the face beside a
   boss, the strip most recently uncovered by an orbit comes out darker
   than it does once settled. Measured: the history colour there is 0.57 to
   0.68 in red against about 1.0 nearby, at 4 samples. The next strip out,
   with 10, is right. It predates stage 4. A first guess, that outline
   texels hand on colour mixed from both sides, was tried and made no
   visible difference, so it was taken out again. The cause is not known.
5. **Keep history across solves**, if dragging dimensions resets too often.
