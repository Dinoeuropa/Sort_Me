# Sustained 1080p Autopilot: render detail before it is needed

**Decision for review:** keep the user-controlled camera. Schedule independent
tiles by their first visible deadline. Reuse fine samples across successive
centred views, and render only the swept area during a pan. Present those
samples from a GPU cache where it wins, with a working CPU path. Accelerate
the measured numerical bottleneck without weakening precision.

This is a proposed design and experiment sequence, not a performance result.
It applies to live `/fractals` playback, not the films. The
[existing zoom contract](2026-12-22-adaptive-deep-zoom-design.md) still
applies, including pin identity, pause, retry, test depths and the three
hardware trials. The one proposed architectural change to that contract is
an optional GPU playback surface alongside the existing 2D canvas.

## What needs to change

At `6bcd5db` the merged renderer has the same tree as the
[measured version](../../continuous-zoom-results.md). In a 60-second
1920×1080 Classic run, CPU-only Chrome delivered 59.89 callbacks/s but lost
full detail after 38.265 s. Its p99 interval was 22.6 ms. With SwiftShader,
the browser delivered 16.75 callbacks/s, p99 137.1 ms. Neither is a
physical-GPU presentation trace. In a separate Mini run the displayed
position held on 159 of 313 callbacks. These are three distinct symptoms:
late detail, irregular callbacks and missing spatial coverage.

| Current behaviour | First experiment | What would disprove the benefit |
| --- | --- | --- |
| `zoom-pool.js` waits for the last answer in a batch. | Let each ready worker pull the next urgent tile. | Less idle time but no gain in useful throughput. |
| `zoom-tiles.js` can compute a whole CPU band before cropping it. | Sample just the requested columns on the original grid. | Instrumented evaluations still scale with full row width. |
| `zoom-player.js` waits for contiguous rows, even when a different region is needed first. | Track independently valid rectangles and their deadlines. | Earlier completions do not increase valid coverage. |
| `zoom-runtime.js` budgets one padded rectangle for an entire interval. | Use nested rectangles after centring and a swept footprint before it. | Fewer samples cost more time, or any frame loses detail. |
| Worker images pass through 2D surfaces before display. | Compare 2D and GPU presentation with the identical tile stream. | Composition is already cheap, or GPU work delays presentation. |

The browser may be limited by more than one stage. Do not infer hardware
performance from software WebGL, or infer a numerical bottleneck from the
iteration cap alone.

## Non-negotiable playback rules

- Slider 1–100, default 50. Advance `60 * log2(1.005) * zoomPace(speed)`
  doublings per active second. Keep the integer plus fractional clock and
  integrate changes at input time. Exclude hidden and paused time only.
  No speed reduction, reset, target change or depth loop to hide a miss.
- At DPR 1, fullscreen must cover 1920×1080. Panel mode keeps at least
  1080 backing rows. Test DPR 2 separately. For every output region, require
  real source coverage and at least one independent spatial sample per
  output pixel in **each** axis. Padding, interpolation, duplicate layers
  and stretched edges buy no detail.
- Preserve the exact pin words, fractal parameters, orientation and original
  mathematical targets. Do not convert absolute depth to a floating-point
  magnification. A genuinely uniform region is valid. A computation that
  runs out of time is not evidence of interior membership.
- Keep diagnostics local and bounded. Preserve the four live fractals,
  manual explorer, fullscreen, pause refinement, reset, visibility and
  retry behaviour. Retain the last valid image and **displayed** depth on
  total failure; explicitly report the limit. A retry must start there.
  Open-ended means no preset endpoint, not unlimited physical resources.

## One pipeline, two independent deadlines

`ZoomClock` predicts where pixels will be needed. A coverage planner turns
the predicted views into tile requests. A scheduler assigns them to CPU
workers or a GPU producer. A cache publishes only validated results. At
each refresh the presenter takes a snapshot of ready coverage, selects a
valid source for each region and draws without waiting for a worker.

The **detail deadline** is the first instant a region would be absent or
undersampled without its replacement. The **presentation deadline** is the
next refresh. A frame can meet one and miss the other. Record both.

### 1. Work units and scheduling

Keep `zoom-runtime.js` responsible for camera math. Split scheduling from
worker transport in `zoom-pool.js`. Replace the batch barrier with a
bounded priority queue. Carry these values through every dispatch:

| Record | Required information |
| --- | --- |
| Sample grid | Fractal and parameters, exact target and pin flag, orientation, local origin, scale mantissa/exponent, grid pitch and integer rectangle, required cap and precision. |
| Request | Generation, unique attempt ID, grid key, halo, first-use and expiry positions, predicted end-to-end cost, reserved bytes. |
| Result | Matching IDs and grid, computed cap, valid interior, backend, payload, sample count, timing and ownership. |
| Frame | Requested and displayed positions, contributing regions, minimum density, uncovered area, queue and memory use, missed deadlines and presentation correlation ID. |

Compute deadlines from **position** at the current speed. Prioritise missing
visible regions, then least slack: time until first use minus measured p95
queue-free service time (setup, compute, transfer and installation). Break
ties by earliest expiry, then request ID. Keep separate costs by backend,
precision and area bucket; pilot a small tile for an unknown class. Split
slow work along its longer dimension. Grow cheap tiles only if transfer
cost falls and deadlines still hold. A speed change reprioritises useful
work; it does not invalidate mathematically identical samples.

One in-flight tile per worker, replenished as soon as the previous result
is consumed. Keep warm workers across ordinary replans. On reset, resize,
pause, path change or disposal, invalidate obsolete attempts. A stale reply
must release its payload and reservation exactly once, even after the slot
has been reused. Check cancellation between bounded computation slices;
terminate an unresponsive worker if necessary. Back off on allocation
failure and requeue unfinished rectangles without losing completed ones.

### 2. Geometry: spend samples where they will still be visible

**Centred zoom.** Use rectangular rings, not circular ones: a screen's
corners matter. Only enter this mode when the projected centre is fixed,
the aspect is stable and successive views nest. For a half-doubling step
`h = 0.5`, let `V[i]` be the world rectangle at position `start + i*h`.
Its width and height shrink by `1/√2` per step. During interval `i`:

1. Own four non-overlapping rings `V[j] minus V[j+1]`, for `j = i…i+3`.
   Sample each at the pitch of **its own exit view** `V[j+1]`. Each ring
   needs that resolution only until it leaves the screen.
2. Fill the remaining centre `V[i+4]` at the pitch of `V[i+1]`. This is
   enough through the end of the current interval. Never leave a hole in
   the middle or substitute a blurry centre.
3. Before crossing into `i+1`, prepare the new inner ring and next centre.
   Retire the outer ring; reuse the other three. The inner ring **and**
   the centre must be ready where the old centre expires. Build up to two
   future intervals within the byte budget. Work from integer-local grid
   coordinates; deep offsets stay relative to the same exact target.

The pitch is sufficient because a centred visible region only shrinks
before its exit. In either axis, required resolution increases monotonically
up to the exit pitch. Store each ring as four disjoint strips, tile those
strips, round source extents outwards and compute a one-texel filter halo
for bilinear sampling. Use half-open ownership boundaries so no pixel is
omitted or counted twice. The halo is not additional visible coverage.

**Cost model, not a benchmark.** With `A = 1920 × 1080 = 2,073,600` and
`r = 0.431730084252` doublings/s at speed 50:

| Quantity | Calculation | Ideal source samples |
| --- | --- | ---: |
| One ring | `A × (2^(2h) − 1)` | 2,073,600 |
| One centre | `A × 2^(−2 × 3h)` | 259,200 |
| First four rings and centre | `4 × A + A/8` | 8,553,600 |
| Each later interval | `A + A/8` every `h/r ≈ 1.158 s` | 2,332,800 |
| Steady state per second | `(A + A/8) × r/h` | 2,014,280 |

For comparison, `planPlate` at a centred 16 doublings requests 2470×1389
over 0.25 doublings with a 400 ms latency input, or 3060×1721 over 0.56
with 950 ms. That is 5.92 or 4.06 million samples/s respectively. These
are two model inputs, not the observed distribution. The ring estimate
excludes priming, rounding, halos, wasted work and the higher per-sample
cost near the focus. Compare **actual** evaluations and elapsed cost, not
the ratio of these estimates.

**Opening and pan.** Do not demand four rings synchronously
on Play. During Draw, retain the valid initial source. If the target is
known, use spare capacity for the immediate successor only. Do not warm
the cold-transition benchmark. From the first requested motion frame,
use the existing source plus adjoining, deadline-ordered tiles until the
ring cache can assume coverage. No unmeasured startup delay. Direct deep
starts must also exercise cold cache fill. To prime gradually, start with
one ring plus its centre, increase the ring count by at most one per
handoff when the next interval is funded, and charge the extra inner ring
to that interval. With `k` rings the centre cost is `A × 2^(−2(k−1)h)`.
If expansion would miss a deadline, retain the current count and replace
its expiring centre and ring. Do not require a four-ring allocation to start.

During the first six doublings the centre can move. Mini can leave the
opening image in about 60 ms. Project the viewport over short intervals,
prioritise the leading edge, and split a forecast wherever a single grid
would exceed budget. Enclose the swept region using bounds on both edges
of each axis, not just two endpoints: for the current path each edge is
`target + (a + b*t) × 2^(−t)` in local coordinates for doubling position
`t`. Include its derivative zero `t = 1/ln(2) − a/b` if `b ≠ 0` and
inside the interval. Split at the centring transition. Render only tiles
intersecting the bounded sweep, at the smallest required pitch. Recheck
actual coverage at every draw. Keep this path for motion that does not nest.
If consecutive predicted refresh footprints are disjoint, schedule those
footprints individually, not a giant strip of invisible intervening world.
Reproject at the actual timestamp; a prediction error is still a miss if
it exposes an uncovered area.

`capturePlate` copies the visible rectangle. Extra backing pixels do
not give it extra world extent. At speed 50, `viewAt` after 1/60 s moves
Mini by 0.296 screen widths; the 10⁶× centred manual start in
`test/zoom-player.test.js` moves by 312.5 screen heights. For ordinary
starts, prioritise the first exposed edge during Draw and invalidate it
if the target changes. Report Draw cost, click-to-motion and all speculative
work. If the edge cannot be ready, count a miss rather than delaying the
clock. No amount of queue tuning can cover an unseen edge from a snapshot.

### 3. Reuse without seams or invented detail

`zoom-tiles.js` must request a true subrectangle from `fractals.js`:
sample `(x + 0.5, y + 0.5)` on the original grid, including `flipY`.
Do not compute a full CPU band then crop, and do not recenter a deep
reference at a rounded tile midpoint. Keep existing full-band callers.

Store escape counts and basin information separately from presentation
where reuse crosses palette changes. For an escape-time ring, compute to
at least the maximum cap required while it is visible. For a lower display
cap use the same capped classification as direct rendering. A capped sample
cannot answer a higher-cap request. Newton needs the actual basin at the
requested stopping rule; require matching caps unless equivalence is proved.
Use exact integer storage for the supported range, or the existing safe
number CPU path for larger counts. Never narrow deep counts to 16 or 32 bits.

Use one worker-fitted palette window and display cap per frame across
all regions. A precoloured tile is eligible only for the identical colour
contract. Recolour cached counts asynchronously on CPU or in a GPU shader.
Do not mix local palette fits. For discontinuous level changes compare a
narrow overlap rendered on both grids; blend only where **both** meet
the density and colour contract. Charge all such work to the experiment.
The precoloured opening snapshot must carry its actual fit, palette ID
and cap. Colour adjoining samples with that exact contract while the
snapshot remains eligible. If metadata is absent or the required cap
changes, use retained raw samples or a complete compatible replacement;
do not mix an unknown snapshot with newly fitted tiles. Include the first
mixed frame in the seam and density checks.

For each draw, clip contributing rectangles to the output and partition
at their edges. Every covered cell must have a valid owner. Measure the
minimum source-to-destination ratio per axis over all contributing layers
with nonzero weight. A gap, missing filter footprint or invalid sample is
a miss. Verify this independently using coordinate-coded renders, not
just the planner's own claims. Report a temporary soft frame if needed.
If there is no spatial overlap, hold the image and counter and record
the stationary miss. Never call either outcome a successful frame.

### 4. Presentation and resource ownership

First implement the coverage contract on Canvas2D as the reference.
`fractal-app.js` already owns a 2D context; it cannot be switched to WebGL
in place. A GPU experiment uses a sibling playback canvas inside the same
fullscreen wrapper, sharing layout and existing controls. Keep the explorer
canvas available for recovery. Switch visibility only after a valid draw;
on exit restore the correct current view and pointer mapping.

Start with WebGL2. Give a single owner the playback texture atlas, filter
gutters and drawing commands. Upload each accepted tile once. Reuse
resident textures via local transforms, clip to valid tile interiors and
batch draws. Compare worker uploads with computing directly into an atlas
in the same GPU context. Do not assume two WebGL contexts share textures.
Keep precision work off the UI thread. No synchronous readback, `finish`
or busy waits in playback. Use asynchronous non-disjoint GPU timer queries
and independent presentation traces. A missing timer is not zero cost.
Evaluate WebGPU only as a separate alternative on supported devices if
WebGL2 misses the budget; require the same tests and fallback.

Before committing a displayed view, retain its transform, colour contract
and independently surviving CPU samples or a loss-safe copy of that image.
Verify the 2D presenter can reconstruct it without a live GPU or worker.
Do not enable a GPU-only path that cannot meet this condition. On GPU
loss restore that view, then request missing future regions through the
worker pool. Inject simultaneous GPU and worker loss to check the hold.
Reserve bytes **before** allocating, including
workers' output, staging, atlas padding, retained references, fallback
and pending transfers. Start the 1080p experiment at a 256 MiB application
allocation ceiling; measure process/GPU memory separately where observable.
Use fewer future tiles on constrained devices, then evict expired and
farthest unused data. Never evict the only valid displayed coverage to
speculate. Do not allocate until failure. On disposal release bitmaps,
buffers, textures, queries and workers. Record the actual ceiling per run.

### 5. Accelerate only verified numerical work

There is already worker-local reference refinement (`extended-reference.js`),
a seahorse series and periodic jumps (`extended-escape.js`), and packed
GPU orbit and block reuse (`deep-float.js`, `escape-gpu.js`). Profile
setup, iterations, colour mapping and transfers separately. Compare these
changes one at a time, using the same coordinates and stopping rule:

1. Reuse a compatible checked reference over adjacent grids. Key by exact
   target, parameters, pin identity, precision and usable iteration reach.
   Extend or rebuild if insufficient. Never substitute the preset for a pin.
2. For Mandelbrot only, compare bounded series/block skips with the existing
   path. Require a conservative error bound covering every skipped bailout;
   if ambiguous, replay from the last valid state at sufficient precision.
   Use proven interior tests only on regions for which they apply. A tile
   with equal corner colours is not a proof.
3. If scalar iteration still dominates, compare a WebAssembly SIMD kernel
   on supported ordinary ranges. Send divergent or ambiguous lanes back to
   the scalar path. No SIMD dependency for unsupported browsers. Do not
   transfer Mandelbrot assumptions to folds, poles or Julia's initial bailout.

## Delivery sequence and rejection tests

Keep each draft isolated and selectable by the local test harness. Start
from the last accepted revision, write a failing test, demonstrate the
failure, change one variable, then replay that test and all prior gates.
Record failures and missing measurements. A local win authorises the next
experiment only; it does not qualify the integrated renderer for release.
Keep an experiment out of the default path if it fails its gate.
If an upstream gate fails, independent prototypes can continue against
recorded inputs or the last accepted backend. Retest the integrated path
before accepting a dependent change. A synthetic overload test can pass
its **failure-handling** assertions while failing continuous playback.

| Order | Experiment and comparison | Required result |
| --- | --- | --- |
| 0 | Instrument `zoom-player`, pool and worker boundaries. Replay a known 60 Hz trace, then inject four 50 ms gaps, three soft frames, one hole and one held position separately. | No false positives; exact counts and positions for all injected faults. Distinguish submission, result arrival, installation, draw and presentation. |
| 1 | Compare batch vs independent dispatch with four workers, 400 queued equal-area tiles, three 4 ms workers and one 16 ms worker. Repeat with reordered completions and cancellation. | ≥90% useful worker utilisation while backlog exists; strictly higher useful tiles/s than batch; one outstanding result per worker, zero stale installs or leaked reservations. |
| 2 | Test CPU subrectangles, persistent workers and adaptive sizes separately. Reassemble a 53×217 fixture in both orientations including edge tiles. Replay mixed costs, reset and rejected transfers. | Zero mismatched pixels; a 7×17 interior computes 119 values before halos, excluding separately counted palette probes. Zero worker recreation on ordinary replans. Dispatch-to-install p95 ≤16 ms per workload including cold tiles. Also report cold setup and warm service separately. |
| 3 | Compare independent projected coverage at every refresh using the opening fixtures below. Replay from Play, including speed changes and a cold deep start. | Zero gaps, stationary steps, blank frames or opening delays beyond the frame budget on continuous fixtures. Overload fixtures must detect every miss and protect displayed depth; never count a hold as continuity. |
| 4 | Compare rings against the original plate planner on matched 60 s Classic trajectories, shallow and 10³⁰×. Include startup, all discarded and speculative work, halos, probes and retries. | ≥30% fewer actual spatial evaluations per trajectory, no increase in elapsed producer work or late frames, zero density misses. Coordinate fixtures: zero holes, duplicate ownership or misplaced pixels. No visible seams in recorded transitions. |
| 5 | Replay the same ready-tile stream through 2D and GPU presentation, then repeat with compute enabled, forcing device loss and restoration. | GPU composition p99 <2 ms including uploads used by the frame; zero synchronous readbacks. No presentation regression, fallback restores the same target and valid depth, no stale GPU results. |
| 6 | A/B each mathematical change with matched full tile grids, including centre and edge tiles at 10¹²× and 10³⁰×. Run independent extreme-depth probes, not just hot repeats. | Combined numeric path ≥2× accepted samples/s on each deep grid versus the unaccelerated branch baseline for this stage, including setup. Zero classification/basin errors; retain the stricter numerical checks below. |
| 7 | Compare concurrency, CPU/GPU split and buffer recycling against a sustained sweep on the same device. Repeat after a 4× throughput change and allocation refusal. | ≥90% of best sustainable useful throughput within 20 completed jobs, both directions. Ten-minute run stays within the allocation ceiling; no outstanding resources after disposal. |
| 8 | Integrate only passing changes. Repeat the hardware trials, endurance and regression matrix below. | Every required trial passes independently; report failures and unverified devices separately. |

### Deterministic comparisons

- **Continuous opening:** preserve the existing harness with 3840×2160
  source pixels over the initial viewport, 1920×1080 destination, speed
  50 and no extra world margin. A simulated producer accepts one complete
  interval's missing rectangles at a time, installing all together at
  submission plus the stated latency, before the first draw at or after
  that instant. No additional installation delay or prefilled future queue.
  Request at time zero. Run Classic with 400 ms per interval at 60 Hz
  for 100 handoffs, checking two ready intervals immediately before each
  of handoffs 6–100. Run Mini at 16 ms per interval, drawing every 16 ms
  through 512 ms; check the first translated frame too. These are planner
  tests, not per-tile latency or device throughput results.
- **Overload:** rerun Mini and the manual 10⁶× case without speculative
  coverage at 400 ms per interval. Verify the viewport-only source cannot
  cover the new edges. Log partial coverage immediately, hold only when
  disjoint, count every held position, and recover at the requested position
  when coverage returns. Test speed changes at 8 and 42 ms separately.
  Keep the failed continuity result visible. The physical Classic trials
  below have no opening exemption or artificial 2× sampling headroom.
- **Seams:** replay coordinate ramps, alternating one-pixel stripes and
  actual fractal samples at the first mixed frame and immediately before,
  at and after each grid change. Independently composite the same underlying
  grids without tile cuts using the declared filter, ownership and palette.
  Require every RGB channel within one 8-bit level of that reference in
  a four-output-pixel strip on each side of every join. Use test-only
  captures outside timed trials. Review the motion recording as well:
  a visible level boundary is a rejection even if the tile oracle passed.
- **Presentation:** compare median paired GPU minus 2D differences for
  p99 interval, maximum interval, missed-frame count and presented fps:
  require ≤0 ms, ≤0 ms, ≤0 and ≥0 fps respectively. Apply the absolute
  hardware limits independently. Test device-loss recovery outside the
  healthy-device timing comparison and record any lost frames separately.

### Measurement protocol

- From the repository root use `node --test test/zoom-*.test.js` for the
  scheduler, coverage and transport, and `node --test test/extended-escape.test.js
  test/deep-float.test.js test/precision.test.js test/escape-gpu.test.js`
  for the numerical and shader controls. Keep the full suite and the browser
  trials independent of these focused checks.
- Use `6bcd5db` plus measurement-only instrumentation as the fixed historical
  baseline. Also compare with the previous accepted stage. Replay identical
  positions, target, caps, layout, speed inputs, visibility and duration.
  Include all work submitted for the run, draining and counting abandoned
  work separately. No credit for skipping frames or leaving a queue unfinished.
- For the 30% work comparison, use a deterministic 3,600-position demand
  trace at 60 Hz. Generate the complete required work list for each planner,
  with a shared recorded latency trace. Execute both to completion, even
  if the original renderer cannot sustain the rate. Compare evaluations
  and total producer time on those lists. Separately replay at wall-clock
  speed for the deadline tests; a starving baseline that renders less
  of the requested path is not a valid denominator for savings.
- Useful utilisation is time spent computing valid, consumed samples divided
  by available worker time during backlog. For throughput count only valid
  samples required by the replay, once. For cost count **every** evaluation,
  including redundant and discarded work. Report time spent per backend,
  not the sum of overlapping CPU and GPU times as wall time.
- Measure dispatch to installation for tile latency. Quantiles use nearest
  rank. Compare three paired runs per optimisation workload, alternating
  baseline and candidate order; require the median paired improvement to
  meet the threshold. Correctness and integrated playback limits apply to
  every run. Expose cold and warm figures separately.
- Sweep worker counts from one up to the smaller of the memory budget's
  allowed count and available logical cores minus one (minimum one).
  Include the current four-worker policy as a control where supported.
  Try CPU only, GPU only where eligible, and mixed production. Exclude
  settings that miss quality or presentation deadlines. With no qualifying
  profile the device fails; there is no winning calibration. No background
  stress loop. Tune using real useful work while playing.
- Log revision, device/CPU/GPU, actual backend per tile, browser, refresh
  rate, viewport/DPR, fixture seed, command or browser steps, expected and
  observed values, cold/warm status and trace location per draft. Extend
  the [measurement report](../../continuous-zoom-results.md) without
  replacing failed results. The 600-entry `zoomStats` ring is not a
  60-second archive; collect outside it during a benchmark.

### Integrated release gate

Run `npm test` on Node ≥20. Retain the 100-handoff simulation, active-time
error ≤10⁻⁹ doublings, two complete future views after priming in the
400 ms Classic fixture, and all previous precision regressions. A future
view now means complete coverage for an interval, not a count of tiles.
Check all 75 pinned coordinates at 10²⁰× against direct iteration (same
classification, ≤1 iteration difference). Repeat the six independent
exterior probes per depth at 10¹⁰⁰¹⁰×, 10¹²⁰⁰⁰× and 10¹³⁰⁰⁰× (≤2
iterations, including escape past 4,000,000 and forced seven-step batches).
These probes do not certify full-frame playback.

With `npm start`, use `/fractals` on a physical accelerated 60 Hz browser.
Record 1920×1080 fullscreen, DPR 1, Classic, speed 50, from the first
requested motion frame. Trace three separate 60-second trials: shallow,
crossing the cold deep-shader boundary without prewarming, and seeded at
10³⁰× with the same path math. Match distinct displayed camera positions
to browser presentation events. Include the first interval and the end
of the capture; repeated presentations of a frozen image do not count.

For repeatability, derive the centred transition position as
`log2(home.scale) + (home.scaleExp ?? 0) − log2(DEEP_SHADER_SCALE)`.
Seed the cold trial six doublings before this position and the deep trial
at `30 × log2(10)` doublings from home. Start each in a fresh session.
Log the actual backend switch and its first use, including speculative
work after Play. A fallback that never executes the deep shader cannot
qualify as a cold shader transition.

**Each trial:** ≥59 presented frames/s, p99 interval ≤18 ms, maximum
≤33.4 ms, zero blank frames, stationary steps, coverage or density misses.
Compare requested vs actual travel (~25.904 doublings over exactly 60
active seconds). Repeat the shallow start for ten minutes with the same
limits and measure resource use. Exercise Mini, Julia, Burning Ship, Newton,
pins, DPR 2, pause/resume, resize, visibility, reset, speed changes and CPU
fallback separately. Report the deepest continuously passing interval
separately from the deepest numerical sample.

Without a physical device and traceable presentation events the hardware
gate is **unverified**. Software traces remain useful for diagnosis, not
acceptance. If a deadline cannot be met, report which stage ran out of
time and the deepest passing interval; do not silently lower the target.
