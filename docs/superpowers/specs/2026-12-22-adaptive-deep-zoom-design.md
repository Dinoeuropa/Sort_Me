# Continuous 1080p fractal zoom

## Decision

Keep the user-selected zoom speed as a ceiling. When computation falls behind,
ease the speed down before sharp detail runs out, then ease back up as new
images arrive. Do not hide a miss by freezing the camera, stretching a coarse
image, skipping the delayed frame in the statistics, or changing the target.
Fixed speed with reduced detail and blocking until the next image finishes
both contradict the viewing goal.

**Compounding rule:** With sufficient rendering capacity, default Autopilot
multiplies the current magnification by 1.03 every 1/60 second. Set the
speed slider to 100 by default, with 3% as its maximum and lower positions
choosing slower rates. Show the selected rate separately from any temporary
slowdown. For each active interval of `dt` seconds, multiply by
`1.03 ** (60 * dt * selectedRate * capacity)`, with both normalized factors
in (0, 1]. Equivalently add the exponent times `log2(1.03)` to the camera's
octave, avoiding overflow. For an actual stall cap the motion interval at
1/30 second and discard the excess; record the full gap in monitoring.
Never accumulate a debt after a stall, background tab or adaptive slowdown.

This applies to live Autopilot on `/fractals` (Mandelbrot, Julia, Burning Ship
and Newton). Keep manual controls, pause refinement, the existing path
dissolve and the separate prerecorded films. Extending arbitrary pins is a
Mandelbrot precision change, not a promise of infinite detail at every point.

At `09dd3ca` a 1920×1080 browser at DPR 1 gave the canvas 1447×816 pixels.
The first 512-step seahorse orbit took 159–164 ms in isolated Chrome calls.
The short shallow run used SwiftShader, not a hardware GPU. These observations
are baselines, not acceptance results.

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
overlapping windows along the path. Start preparing the next loop before the
dissolve. Rate-limit speed changes; never catch up by jumping after a stall.

Keep expensive reference construction and palette fitting in workers. Reuse
the worker's orbit for both where applicable. Send small, position-tagged
tiles to the compositor as they finish. Reproject them from their own view
into the current view; retain the last valid image underneath until coverage
is complete. Use consistent palette parameters across a job. Replace obsolete
work on reset, resize, path change, pause and resume. Release discarded bitmaps
and ignore late messages using generation and job IDs.

Keep CPU worker fallback when WebGL2 is unavailable. If hardware limits or a
worker failure make the requested quality impossible, preserve the last valid
picture, expose the limitation and count it as a failed run. Never run the
expensive deep computation on the UI thread as a recovery mechanism.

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
   a replacement is incomplete. Include the opening, blends and dissolve;
   do not count interpolated pixels or duplicate layers as new samples.
5. **Progressive tiles.** For a multi-tile job, show a new visible tile
   before the job finishes. Compare against a complete reference using
   coordinate-coded tiles delivered out of order: zero uncovered or
   misplaced pixels, including partial edge tiles and flipped views.
6. **Adaptive prediction.** At slider values 1, 50 and 100, with controlled
   100, 400 and 1200 ms delays, predicted travel in log₂ magnification
   must be within 5% of actual travel at constant throughput. For a
   100 → 1200 → 100 ms delay sequence, speed must decrease then recover
   without reversing, stopping or exceeding the selected speed. Confirm
   motion at 30, 60 and 120 Hz and after an injected delayed callback.
   With sufficient capacity and default speed, assert 1.03× after one
   nominal step, 1.0609× after two and 5.891603104045746× after one second
   at all three refresh rates (relative error ≤10⁻⁹). A 400 ms forecast
   should cover 2.03279410646× at that rate, not a linear 1.72×. Verify
   a 250 ms stall moves by at most two nominal steps and the next normal
   step adds no catch-up motion.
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
reset, fallback and loop handoff for regressions. Run the full Node suite.

Report software-renderer results separately. Without target hardware or
presentation evidence the hardware gate remains **unverified**, even if
all deterministic checks pass. Do not relax a threshold after seeing a miss.
