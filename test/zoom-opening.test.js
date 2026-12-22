import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import * as views from "../src/fractal-view.js";
import {viewOffset} from "../src/precision.js";
import {autoZoomTarget, presetById} from "../src/fractals.js";
import {distance, position, rate} from "../src/zoom-runtime.js";
import {ZoomPlayer} from "../src/zoom-player.js";

// Run the page's real callbacks without initializing unrelated DOM controls.
const source = readFileSync(new URL("../src/fractal-app.js", import.meta.url), "utf8");
function opening() {
  const start = presetById("mandelbrot", "classic");
  const state = {
    home: start, view: start, finished: true, fractalId: "mandelbrot", baseDepth: 48,
    epoch: 0, exploreToken: 0, shownJob: 0, flightJob: 0, autoZoom: false,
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
    renderJob: view => ({fractalId: "mandelbrot", preset: view}),
    canAutoZoom: () => true, exploredLevel: () => 48, paintGpuFrame: () => false,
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
    "freezeCursor", "wakeZoom", "requestDetail", "canExplore",
  ];
  const callbacks = functions.map(name => source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0]);
  callbacks.push(source.match(/document.addEventListener\("visibilitychange"[^]*?\n\}\);/)[0]);
  runInNewContext(callbacks.join("\n"), page);
  return page;
}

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
