# Reusing earlier frames in the path tracer

Status: stages 1 and 2 built (`src/history.ts`), stage 2 behind `?reuse=1`; stages 3–5 proposed.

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
3. **Filter by history length.** Smooth harder where n is small, so newly
   revealed edges are not raw grain.
4. **Half-resolution tracing while moving**, if stage 2 costs too much frame
   rate.
5. **Keep history across solves**, if dragging dimensions resets too often.
