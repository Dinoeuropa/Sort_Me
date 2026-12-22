# Live Autopilot: measurement report

**Not accepted for uninterrupted 1080p playback.** The user-selected clock, drawing
resolution and new deep samples are measurable independently. None establishes
that a fresh, sharp image reaches every display refresh. A missed frame does not
change the zoom rate. No hardware-accelerated presentation trace was available.

Scope: `/fractals`, not the prerecorded films. See the [acceptance criteria](superpowers/specs/2026-12-22-adaptive-deep-zoom-design.md)
and [implementation plan](superpowers/plans/2026-12-22-continuous-zoom.md). Baseline
`c25e599`, Linux x64, Node 22.24.0, four virtual CPUs, Chrome 157.0.8103.50 headless,
1920×1080 unless noted. Both browser configurations below use software rendering.

## What the checks establish

1. **Resolution — passed for the tested layouts.** At DPR 1 the panel used
   1915×1080 for about 1448×816 CSS pixels and fullscreen used 1920×1080. Exit
   restored the panel. DPR 2: 2894×1632 and 3840×2160 respectively. These are
   backing dimensions, not a count of independent samples.
2. **Worker isolation — partial.** Live tile jobs perform fitting and reference
   construction in workers. Cold and repeated browser worker probes below had
   no observed page long tasks. This is not a trace of a live GPU transition.
3. **Future views — passed in simulation.** A 400 ms producer, Classic, speed
   50 and 60 Hz: two completed views before each of 95 post-priming handoffs,
   100 total handoffs, no undersampling, at most two queued and one in progress.
   Cancelled results cannot replace a later job; late bitmaps are closed.
4. **Sharpness — failed.** SwiftShader missed full source coverage on 31 of 251
   fullscreen callbacks in the `8c5158a` run. DPR 2 also missed on both software
   configurations. A clipped or interpolated image is not counted as full detail.
5. **Progressive tiles — passed in controlled tests.** The compositor draws
   completed contiguous rows before the last tile. The 53×217 coordinate fixture
   reconstructs every pixel, including 7-pixel and 17-pixel edges, in both
   orientations. This is not a guarantee of visually seamless presentation.
6. **Pace — passed in simulation.** At 1, 50 and 100 the camera matches elapsed
   active time within 10⁻⁹ doublings at 30, 60 and 120 Hz, including a 250 ms
   gap, a split-speed interval and ten paused seconds. The default gives
   4.31730084252 doublings in ten seconds. Predicted travel for 100, 400 and
   1200 ms matches the rate formula. This doesn't guarantee job completion times.
7. **Monitoring — passed in simulation.** The bounded history detected 4/4
   injected gaps and 3/3 soft frames. The player test checks actual draw
   rectangles and integrates speed changes separately. Browser callback entry
   times and RAF timestamps are not interchangeable or proof of presentation.
8. **Pins — passed numerical fixtures.** At 10²⁰×, 75/75 escape counts over
   three 5×5 grids agreed exactly with direct 320-bit fixed-point iteration,
   including exterior and capped pixels. Tests preserve both coordinate words,
   including an exterior pin past the former endpoint. A uniform region is valid.
9. **Open-ended depth — numerical checks passed; sustained playback unverified.**
   The clock retained 1,000 fractional advances beyond 2⁵³ doublings. New 16×8
   tiles were computed at two depths beyond each preset's old limit. Six exterior
   counts at each of 10¹⁰⁰¹⁰×, 10¹²⁰⁰⁰× and 10¹³⁰⁰⁰× matched the separate
   155-digit Decimal reference exactly, including with 7-step batches. That
   reference uses a closed-form derivative on the repeating tail, not millions
   of unskipped fixed-point iterations. The deepest checked sample escaped at
   4,473,436 iterations. This is not a full image at that depth. Nonlinear tails
   still use floating point; arbitrary pins can need much more work. Worker
   exponents, iteration offsets, BigInt storage and browser surfaces are finite.
10. **Scaling — partial.** The simulated controller picked at least 90% of the
    best measured profile within 20 batches after a fourfold change. Tests cover
    GPU loss, rejected transfers, unavailable workers, holding and retrying.
    Worker concurrency is bounded at four; the tests do not establish peak
    throughput or memory-pressure behavior on a physical device.

## Browser measurements

`8c5158a`, Classic Mandelbrot, speed 50, fullscreen, DPR 1, approximately ten
seconds. Intervals are in milliseconds; p99 is the 99th percentile.

| Software configuration | RAF median / p99 / max | Player median / p99 / max | Soft / recorded | Replacements | Doublings/s |
| --- | --- | --- | --- | --- | --- |
| SwiftShader | 33.4 / 83.4 / 116.7 | 37.6 / 105.6 / 414.6 | 31 / 251 | 13 | 0.432 |
| Chrome `--disable-gpu` | 16.7 / 16.8 / 16.8 | 16.7 / 20.6 / 22.6 | 0 / 600 | 16 | 0.432 |

The largest SwiftShader gap includes fullscreen entry. CPU-only history covers
the last 600 callbacks. No page or console errors in those runs. Earlier DPR 2
tests had a minimum density of 0.36; SwiftShader fullscreen median was 91.7 ms
and p99 347.9 ms. CPU-only fullscreen median was 20.1 ms with 202 soft frames.
In short DPR 1 panel checks Julia, Burning Ship and Newton kept the selected rate
but missed 34, 4 and 24 frames of detail respectively on SwiftShader. With GPU
disabled the same checks recorded zero soft frames and 7, 8 and 9 replacements.

Browser worker probes at `8c5158a` used a fresh module worker per depth,
`viewAt(path, position(0n, Math.log2(10) * depth))`, `zoomCap` with base 48,
and the 16×8 rectangle at (952,536) in a 1920×1080 image. Cold includes
worker startup. Hot repeats used the same job ID, then a new ID in that worker.

| Magnification | Cap | Cold ms | Hot ms, same / new job | Distinct colors |
| --- | ---: | ---: | ---: | ---: |
| 10¹²× | 4,001 | 465 | 4.3 / 3.2 | 72 |
| 10³⁰× | 10,698 | 412 | 4.1 / 15.4 | 42 |
| 10³⁶× | 12,930 | 280 | 2.2 / 21 | 48 |
| 10¹⁰⁰¹⁰× | 3,723,816 | 705 | 3.9 / 13 | 48 |
| 10¹²⁰⁰⁰× | 4,464,207 | 786 | 3.2 / 9.8 | 40 |

## Draft log and reproduction

Use `npm test` for the suite. Focused commands below use `node --test` followed
by `test/<name>.test.js` for each named fixture. Start the browser build with
`npm start`, open `/fractals`, Draw, then Autopilot. Compare an independent
RAF trace with `document.querySelector("#canvas").zoomStats`: `frames` retains
the latest 600 records; `gaps` and `soft` are cumulative. Capture from the first
requested frame and retain the trace outside the ring for a longer trial.

For a local **callback diagnostic**, enter fullscreen after Draw, keep the tab
visible and run this in DevTools before starting playback. It samples the first
60 seconds of a new, uninterrupted dive. The browser's Performance panel must
also record actual frame presentation; this snippet cannot measure it.

```js
const canvas = document.querySelector("#canvas");
const previous = canvas.zoomStats;
const samples = [];
const deadline = performance.now() + 90000;
let last, elapsed = 0;
function observe() {
  const stats = canvas.zoomStats;
  const frame = stats?.frames.at(-1);
  if (stats !== previous && frame && frame !== last) {
    samples.push(frame);
    elapsed += frame.gap;
    last = frame;
  }
  if (elapsed < 60000) {
    if (performance.now() >= deadline) return console.warn("Incomplete run", samples.length);
    return requestAnimationFrame(observe);
  }
  const gaps = samples.map(f => f.gap).sort((a,b) => a-b);
  console.table({
    callbacksPerSecond: samples.length * 1000 / elapsed,
    p99ms: gaps[Math.ceil(.99 * gaps.length) - 1],
    maxMs: gaps.at(-1),
    undersampled: samples.filter(f => f.density < 1).length,
    stationary: samples.filter(f => f.travel === 0).length,
    doublings: samples.reduce((sum,f) => sum + f.travel, 0)
  });
}
requestAnimationFrame(observe);
document.querySelector("#zoom-playback").click();
```

| Draft | Check and observed change |
| --- | --- |
| `2094455`, `1b89fc5`, `4c633ba` | `zoom-runtime`, `zoom-tiles`, `zoom-player`: throughput recovery initially failed; resampling met the simulated 90% threshold. Short opening horizon caused 14 soft frames; corrected forecast gave zero across 100 handoffs. |
| `50896a6`, `e94f371` | `extended-escape`, `deep-float`, `precision`: missing sampler 0/8 → 8/8. Newton root and conversion 9/11 → 11/11. Julia bailout, tangential and quadratic cases at exponent −1250 failed 3/3 → passed 3/3; 48 focused tests passed. |
| `cc54e07` → `f506d96` | Chrome panel, 7 s: 0 replacements and 105/120 soft → 2 replacements and 78/140 soft. Direct shallow CPU sampling measured 194 vs 1,910 ms. Throughput improved; sharpness still failed. |
| `f9176e7`, `2640143` | `zoom-player` startup, resize, source exhaustion: 4/7 → 7/7. `zoom-tiles` palette overflow, pin, focal clipping: 6/9 → 7/9 → 9/9. At 399 doublings all 256 original probes were capped. Changed the cap slope and added focal probes. |
| `782ce17` → `006d0ee` | `zoom-player`, `zoom-pool`, `fractal-page`: a recording exposed a hard seam. Three edge/hover tests failed, then passed. Resize 8/9 → 9/9, retry 9/10 → 10/10, first-frame travel 10/11 → 11/11, coordinate/early-overlay negative controls 11/13 → 13/13. Second/third worker refusal 2/3 → 3/3 and 3/4 → 4/4; transfer rejection 4/5 → 5/5. |
| `50bf759`, `41c322f`, `f566196` | `zoom-runtime`, `escape-gpu`, `fractal-page`: deep restart lost 39,863 exponent units and software shader boot ran; both failed then passed. Fullscreen exit gate failed then passed. Stubbing workers left a 1,117 ms stall. Avoiding software settled shaders reduced the immediate panel maximum from 1,088–1,350 ms to 213 ms. A prior GPU-disabled diagnostic emitted two ReadPixels stall warnings. |
| `06eecfb`, `3e180a5`, `8c5158a` | `zoom-tiles`, `zoom-pool`, `fractal-page`: flat 10³⁰ center tile at ~952 ms → nonuniform at ~3 ms in Node. Browser hot 629 ms → 4.1 ms. Cold batch 96 rows → 1. Click dropped 4/4 → started 4/4 in each software configuration, plus 2/2 reactive fullscreen starts each. Paused pointer sweep retained the player, resolution and depth; resume, exit and reset worked. |

**Hardware gate still open.** No depth has been verified at the required
presentation rate. The three 60-second 60 Hz trials (shallow, cold shader
transition and 10³⁰×) require a physical accelerated browser and presentation
traces: ≥59 presented fps, 99% intervals ≤18 ms, none >33.4 ms, no blanks,
stationary steps or density misses. The shorter software tests do not qualify.
