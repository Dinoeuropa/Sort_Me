# Continuous zoom implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep Autopilot moving at the selected rate, compute new detail beyond old limits and measure whether 1080p is sustained.

**Architecture:** Separate the active-time clock and coverage planner from rendering. Workers produce transferable bands; a bounded compositor owns the current and future images. Switch numerical backends by representable pixel scale, not by stopping the camera.

**Tech Stack:** Browser ES modules, WebGL2, Canvas2D, BigInt, workers, Node tests.

## Global Constraints

Keep slider 1–100, default 50, fixed rate `60 * Math.log2(1.005) * zoomPace(speed)` doublings/s.
No automatic restart, automatic speed adjustment, main-thread deep computations or network reporting.
Follow `docs/superpowers/specs/2026-12-22-adaptive-deep-zoom-design.md` for thresholds. Record each draft's failing and passing checks. Treat a missing hardware trace as unverified.

### Task 1: Worker-only extended precision

Files: create `src/extended-escape.js`, `test/extended-escape.test.js`; update `src/deep-float.js` only if necessary. No app/worker wiring in this task.

- [ ] Run `node --test test/extended-escape.test.js` with failing tests for spec checks 8 and 9. Exercise real computations at former endpoints, including fixed-point oracle comparisons and cap >4,000,000.
- [ ] Export `extendedSampler(fractalId, preset, cap)` returning `(dx, dy) => ({iteration, basin})`. Inputs are full job preset (including center low words, params, scale and optional scaleExp as in autoZoomView); offsets in mantissa units, i.e. true offsets are `dx * 2**(preset.scaleExp ?? 0)` and likewise dy. Basin is -1 outside Newton. Support all four fractals beyond former floors, prioritizing the seahorse path beyond 10^12000. Derive precision from scale and guard bits, do not clamp at old limit. Use the known repeating orbit and analytic skips where valid rather than materializing millions of repeated steps. Fail explicitly if unable to represent the calculation. Never silently retarget pins.
- [ ] Verify `node --test test/extended-escape.test.js test/deep-float.test.js test/precision.test.js` then full suite. Commit the numerical backend and tests. Document any unverified checks in your report.

### Task 2: Active-time camera and coverage

Files: `src/zoom-runtime.js`, `test/zoom-runtime.test.js`.

- [ ] Test the clock with `assert.ok(Math.abs(travel - 4.31730084252) < 1e-9)` for 10 seconds at 50; include 30/60/120 Hz, visibility, live changes, >2^53 octaves, 100/400/1200 ms forecasts. Check DPR, sampling and missed frames.
- [ ] Implement integer + fractional position, local view math, source size `ceil(destination * 2 ** travel * margin)`, queue, monitoring and capacity controller. Verify queue generations, handoffs and device profiles with `node --test test/zoom-runtime.test.js`. Commit.

### Task 3: Progressive rendering

Files: `src/zoom-gpu-worker.js`, `src/zoom-tiles.js`, `test/zoom-tiles.test.js`.

- [ ] Test nonuniform strip sizes, out-of-order coverage, CPU fallback, context loss and cancellation using `node --test test/zoom-tiles.test.js`.
- [ ] Move palette fit to worker, stream exact tagged bands, bound outstanding transfers and use extendedSampler for unsupported depths. Keep unfinished rows at constant height. Verify focused tests and commit.

### Task 4: Page integration and acceptance

Files: `src/fractal-app.js`, `src/zoom-player.js`, `fractals.html`, `styles.css`, `test/fractal-page.test.js`, `test/zoom-player.test.js`, `README.md`.

- [ ] Replace superseded code-pattern assertions with behavior checks for controls, timing, cancellation, future coverage and failure handling. Run `node --test test/fractal-page.test.js test/zoom-player.test.js` before wiring.
- [ ] Connect clock, predictive queue, tile composition, worker lifecycle, pause and fullscreen. Verify the focused checks and run `npm test`. Commit.
- [ ] Exercise `/fractals` in Chrome at 1920×1080, including resize, rate changes, pause, reset, fallback and deep transitions. Compare browser metrics with independent measurements. Record pass, fail or unverified for each gate, review the diff and commit documentation.
