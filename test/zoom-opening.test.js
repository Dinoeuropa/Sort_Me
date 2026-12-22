import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import * as views from "../src/fractal-view.js";
import {hasDeepCenter, viewOffset} from "../src/precision.js";
import {autoZoomTarget, presetById} from "../src/fractals.js";
import {distance, position, rate} from "../src/zoom-runtime.js";
import {ZoomPlayer} from "../src/zoom-player.js";

// Run the page's real callbacks without initializing unrelated DOM controls.
const source = readFileSync(new URL("../src/fractal-app.js", import.meta.url), "utf8");
function opening() {
  const start = presetById("mandelbrot", "classic");
  const state = {
    home: start, view: start, finished: true, fractalId: "mandelbrot", baseDepth: 48,
    epoch: 0, exploreToken: 0, shownJob: 0, flightJob: 0, autoZoom: false, shownCap: 48,
  };
  const page = {
    ...views, viewOffset, ZoomPlayer, autoZoomTarget, state, player: null, zoomFrame: 0,
    currentFractal: () => ({kind: "escape"}),
    zoomSpeedInput: {value: 50}, error: {}, now: 0, performance: {now: () => page.now},
    glide: {factor: 1, panX: 0, panY: 0}, newestBand: 0, refine: {key: "", raf: 0},
    document: {
      hidden: false,
      addEventListener(name, callback) { page[name] = callback; },
      createElement: () => ({getContext: () => ({drawImage() {}, putImageData() {}})}),
    },
    ctx: {setTransform() {}, drawImage() {}}, ImageData: class {},
    canvas: {width: 100, height: 100, getContext: () => page.ctx},
    viewBox: () => ({width: 100, height: 100, dpr: 1}),
    requestAnimationFrame(callback) { page.next = callback; return 1; },
    cancelAnimationFrame() {}, renderChrome() {}, dropGpuWarp() {},
    currentPreset: () => start, hasDeepCenter,
    canAutoZoom: () => true, exploredLevel: () => 48, gpuAvailable: () => false,
    gpuDrawLimit: () => 4096, gpuClock: {cost: 10000}, GPU_ITER_LIMIT: 16384,
    gpuPaletteWindow: () => ({floor: 0, top: 48}),
    renderEscape(job) {
      const task = new Promise(resolve => {
        page.complete = () => resolve({...job, jobId: 1, iterations: []});
      });
      task.jobId = 1;
      return task;
    },
  };
  const functions = [
    "scheduleEscape", "applyEscapeResult", "viewMoved", "viewIsMoving", "pictureView",
    "usingReactiveFrame", "startAutoZoom", "capturePlate", "cancelGlide", "cancelRefine",
    "freezeCursor", "wakeZoom", "requestDetail", "canExplore", "paintGpuFrame",
    "displayRaster", "holdShownFrame", "sharpenGpuFrame", "renderJob",
    "shiftPicture", "zoomInsidePlate", "stopAutoZoom", "haltAutoZoom", "resetExplore",
  ];
  const callbacks = functions.map(name => source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0]);
  callbacks.push(source.match(/document.addEventListener\("visibilitychange"[^]*?\n\}\);/)[0]);
  runInNewContext(callbacks.join("\n"), page);
  return page;
}

test("manual navigation at extreme depth keeps the paused player available to resume or reset", () => {
  const page = opening();
  const deep = {...page.state.view, scale: 1.5, scaleExp: -33238};
  page.state.view = deep;
  page.startAutoZoom();
  const player = page.player;
  page.stopAutoZoom();
  page.shiftPicture(50, 50, .5, 0, 0);
  page.shiftPicture(0, 0, 1, 5, 3);
  assert.equal(page.state.flightJob, 0);
  assert.equal(page.player, player);
  assert.equal(page.state.view, deep);
  page.startAutoZoom();
  assert.equal(page.player, player);
  assert.equal(player.clock.paused, false);
  page.resetExplore();
  assert.equal(page.player, null);
  assert.equal(page.state.view.scale, page.state.home.scale);
  assert.ok(page.state.flightJob);
});

test("pausing at a worker-only depth never submits deep jobs to the legacy renderer", () => {
  const page = opening();
  page.state.view = {...page.state.home, scale: 2 ** -120};
  page.startAutoZoom();
  page.stopAutoZoom();
  page.shiftPicture(0, 0, 1, 5, 3);
  assert.equal(page.state.flightJob, 0);
  assert.ok(page.player);
});

test("a reactive Julia preview is not captured until all Mandelbrot GPU bands replace it", () => {
  const page = opening();
  page.gpuAvailable = () => true;
  page.state.cursorParam = {x: -.8, y: .1};
  let rows = 0;
  page.paintGpuEscape = job => {
    assert.equal(job.fractalId, "mandelbrot");
    assert.equal(job.rows.from, rows);
    rows = job.rows.to;
    return {getContext: () => ({isContextLost: () => false, getError: () => 0, NO_ERROR: 0})};
  };
  page.startAutoZoom();
  assert.equal(page.state.zoomQueued, true);
  assert.equal(page.state.samples, 0);
  for (let i = 0; i < 100 && rows < 100; i++) {
    assert.equal(page.player, null);
    page.now += 16;
    page.next();
  }
  assert.equal(rows, 100);
  assert.equal(page.state.autoZoom, true);
  assert.equal(page.state.samples, 10000);
  assert.equal(page.player.clock.now, page.now);
});

test("a failed GPU band falls back to a complete CPU opening before playback", async () => {
  const page = opening();
  page.gpuAvailable = () => true;
  page.paintGpuEscape = () => null;
  page.scheduleEscape();
  page.startAutoZoom();
  assert.equal(page.player, null);
  page.next();
  assert.ok(page.state.flightJob);
  assert.equal(page.player, null);
  page.complete();
  await Promise.resolve();
  assert.equal(page.state.autoZoom, true);
  assert.equal(page.state.zoomQueued, false);
});

test("a queued CPU opening completed while hidden adds no travel on return", async () => {
  const page = opening();
  page.scheduleEscape();
  page.startAutoZoom();
  assert.equal(page.state.zoomQueued, true);
  page.document.hidden = true;
  page.visibilitychange();
  page.now = 100;
  page.complete();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(page.error.textContent, "");
  page.now += 10000;
  page.document.hidden = false;
  page.visibilitychange();
  assert.equal(page.state.autoZoom, true);
  assert.equal(distance(page.player.clock.at, position()), 0);
  assert.ok(Math.abs(distance(page.player.clock.tick(page.now + 100), position()) - .1 * rate(50)) < 1e-9);
});
