# Open-ended 1080p fractal zoom at a user-controlled pace

## Decision

The existing **Zoom in speed** slider controls a constant visual pace:
each doubling takes the same time at every depth until the user changes
the slider. Keep its 1–100 range and default of 50. Show seconds per
doubling. Do not adjust speed based on render time or buffer depth.

Preserve the existing 60 Hz feel: use `60 * log2(1.005) * zoomPace(speed)`
doublings per second (about 2.32 seconds per doubling at 50). Advance
the camera by that rate times elapsed active seconds, independent of
refresh rate. A slider change applies from the instant of input without
moving the camera retroactively. Exclude paused and hidden time. If a
foreground frame is late, present the current position on the timeline;
record the gap as a miss, not as permission to slow the timeline.

Live Autopilot on `/fractals` (Mandelbrot, Julia, Burning Ship and Newton)
has no preset endpoint. Never dissolve back to the start, replay a stored
sequence or change targets to simulate depth. Keep manual controls, pause
refinement and the separate prerecorded films. A chosen point may genuinely
lead into a uniform region. Infinite magnification does not imply infinite
visible structure at every point.

At `09dd3ca` a 1920×1080 browser at DPR 1 gave the canvas 1447×816 pixels.
The first 512-step seahorse orbit took 159–164 ms in isolated Chrome calls.
The short shallow run used SwiftShader, not a hardware GPU. These observations
are baselines, not acceptance results.

## Depth is limited by available computation

At `09dd3ca`, Classic Mandelbrot reports the path complete and rejects GPU
rendering at 10^10010×. At 10^12000× the iteration request is clamped to
4,000,000. Removing the fade or raising either number is insufficient.

- Store completed doublings as an arbitrary-size integer plus a bounded
  fractional octave. Pass local scale differences to drawing code. Format
  the magnification without converting the whole value to a JavaScript
  number. A huge integer exponent must not swallow the next fractional step.
- Derive precision from the absolute pixel spacing plus guard bits. Refine
  the target and its orbit ahead of time in workers, using the original
  mathematical definition or exact input coordinates, not extra zeroes
  appended to a rounded center. Check the finer result before replacing
  the active reference. Preserve the same target through each transition.
- Treat shader loop counts, integer ranges and texture sizes as limits on
  **one batch**, never on the entire dive. Carry unfinished work across
  batches using local indices, iteration offsets and rescaled deltas.
  A batch that runs out of steps is unresolved, not an interior pixel.
  Use arbitrary-precision CPU workers when the GPU cannot represent a job.
- Measure completed work, transfer time, queue occupancy and missed frames
  locally. Increase parallel work when it improves useful throughput; back
  off if latency or memory pressure rises. Bound outstanding tiles and
  recycle buffers. Do not run an allocation-to-failure stress test, busy
  loop, or saturate an idle device just to raise utilization.
- Distinguish a temporary rendering delay from inability to resolve a new
  view. If no backend can produce a valid next view, retain the last valid
  frame and its actual depth, explain the resource limit, and allow retry
  at the same point. Never advance the displayed counter over a frozen
  image. This is a failed continuous run, not a successful loop.

## Rendering design

Keep the visible canvas 2D. Add a fullscreen viewing mode with accessible exit
and pause controls. Size its backing buffer separately from the page layout.
The panel view preserves aspect ratio and downsamples the render to fit.
Calculate **usable detail** from the source rectangle mapped to the viewport,
not the allocated texture or cumulative sample counter. Account for padding,
zoom travel during rendering, and time needed for handoff. An enlarged copy
never increases usable detail.

Use one shared camera model for prediction and presentation. Integrate speed
in log magnification over elapsed time. Estimate when the current image will
fall below the required sampling density and compare that with measured
end-to-end time to produce its replacement. Use a bounded queue of future
views, with a current view and a partial replacement kept separately. Plan
overlapping windows along the path. Recalculate future coverage on speed changes without resetting
the current camera or discarding still-useful images.

Keep expensive reference construction and palette fitting in workers. Reuse
the worker's orbit for both where applicable. Send small, position-tagged
tiles to the compositor as they finish. Reproject them from their own view
into the current view; retain the last valid image underneath until coverage
is complete. Use consistent palette parameters across a job. Replace obsolete
work on reset, resize, path change, pause and resume. Release discarded bitmaps
and ignore late messages using generation and job IDs.

Keep CPU worker fallback when WebGL2 is unavailable. During a temporary
delay keep moving through the best available image at the selected rate,
expose any quality miss and count it as a failed run. Never run expensive
deep computation on the UI thread as a recovery mechanism.

Preserve both words of pinned coordinates from selection through camera
movement and worker rendering. Use a local reference orbit for arbitrary
Mandelbrot pins, separate from the specialized seahorse orbit. A pin can
legitimately be inside the set or outside it; do not silently move it to
manufacture detail.

## Per-draft acceptance checks

Write the failing check first. For each draft record the revision, environment,
fixture, command, expected and observed values, and pass/fail status. Repeat
after every correction. Run the affected browser flow as well as unit checks;
rerun prior gates after integration. Only a measured pass counts. A failed
or unmeasured draft is not a completed improvement.

1. **Resolution.** At 1920×1080 DPR 1, fullscreen must occupy the viewport
   with at least 1920×1080 backing pixels. Panel mode must render at least
   1080 rows internally. Verify resize and return from fullscreen, with
   aspect rounding error at most one pixel. Check DPR 2 separately.
2. **Worker isolation.** Trace a cold transition into deep Mandelbrot and a
   repeat. Zero high-precision orbit builds or palette probes on the page
   thread during Autopilot, including fallback. No page task of 50 ms or
   longer attributable to these operations.
3. **Future views.** With a deterministic 400 ms producer at default speed,
   after priming, two complete future views must be available immediately
   before each of 20 handoffs. Reject every stale result in reordered
   response tests covering reset, target change, resize and pause. Verify
   the queue stays bounded over 100 handoffs.
4. **Sharpness.** At every measured 1920×1080 fullscreen frame, valid
   source samples must cover the entire frame at a density of at least
   one per output pixel in both axes. Check the underlying image wherever
   a replacement is incomplete. Include the opening, blends and precision changes;
   do not count interpolated pixels or duplicate layers as new samples.
5. **Progressive tiles.** For a multi-tile job, show a new visible tile
   before the job finishes. Compare against a complete reference using
   coordinate-coded tiles delivered out of order: zero uncovered or
   misplaced pixels, including partial edge tiles and flipped views.
6. **Constant pace and prediction.** At slider values 1, 50 and 100, with controlled
   100, 400 and 1200 ms delays, predicted travel in log₂ magnification
   must be within 5% of actual travel. Simulate 10 active seconds at
   30, 60 and 120 Hz, with a variable render delay and a 250 ms foreground
   callback gap. At each timestamp the camera must match the selected
   rate times active time within 10⁻⁹ doublings. At speed 50 the total
   must be 4.31730084252 doublings. Change speed halfway between frames:
   verify the exact sum of travel at each rate, with no discontinuity.
   Pausing or hiding the page for 10 seconds adds zero travel on resume.
7. **Monitoring.** Collect frame intervals, image age, minimum effective
   resolution, queue depth, requested speed and actual travel in a bounded
   local history. Compare against independently recorded frame timestamps
   and source rectangles. Detect every injected 50 ms gap and undersampled
   frame, with no false alarms on an ideal 60 Hz trace. No network reporting.
8. **Pinned precision.** For three distinct non-preset Mandelbrot boundary
   pins at 10²⁰×, verify adjacent horizontal and vertical coordinates remain
   distinct and the center remains pinned within half a pixel. Compare a
   5×5 grid per pin with direct fixed-point iteration at the same cap:
   identical escape classification and at most one iteration difference.
   Use fixtures that exercise both escape and non-escape across the suite.
9. **Open-ended depth.** Seed the live camera just before each former
   Autopilot endpoint, including pins. Cross it and render at least two
   newly computed views beyond it with no reset, reversal, retargeting
   or invalid coordinates. Check 1,000 fractional steps starting beyond
   2^53 completed doublings without losing a step. This camera test alone
   cannot pass the rendering gate. At 10^10010× and 10^12000× on the
   Mandelbrot seahorse path, render fresh tiles with distinct adjacent
   coordinates and nonuniform escape counts. Compare five exterior samples
   per depth to independent higher-precision reference results within two
   iterations, including an escape beyond 4,000,000. Repeat with a forced
   small batch size. These are test depths, not replacement ceilings.
10. **Hardware scaling.** Replay identical work with simulated slow and
    fast workers, then vary available throughput by 4× mid-run. With
    pending work, reach at least 90% of the best measured sustainable
    throughput for each profile within 20 completed jobs, at the same
    output quality and camera pace. Compare against a sweep of supported
    concurrency settings on that workload. Inject GPU loss, allocation
    refusal and total backend failure. Verify bounded in-flight resources,
    zero stale results, correct fallback or explicit limit reporting, and
    recovery at the same target. Report the deepest independently verified
    view separately from the deepest view sustaining the performance gate.

## Integrated performance gate

Run three 60-second foreground trials on a hardware-accelerated 60 Hz
browser at 1920×1080, DPR 1, default zoom speed, Classic Mandelbrot:
one starting shallow, one crossing the cold deep-shader transition, one
starting at 10³⁰×. Seed the camera using the same path math, without
prewarming the cold trial. Capture from the first requested motion frame,
including handoffs. Document device, GPU, browser, refresh rate and revision.

Each trial must average at least 59 presented frames/s, with 99% of frame
intervals ≤18 ms, none >33.4 ms, no blank frames, no stationary camera
steps and no sampling-density misses. Check browser presentation traces
alongside animation callbacks; callbacks alone cannot prove presentation.
Record actual travel so slowing down cannot conceal a stalled renderer.
Test the other three Autopilot fractals, speed changes, pause/resume,
reset, fallback and precision handoff for regressions. Run the full Node suite.

Report software-renderer results separately. Without target hardware or
presentation evidence the hardware gate remains **unverified**, even if
all deterministic checks pass. Do not relax a threshold after seeing a miss.
