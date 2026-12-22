import test from "node:test";
import assert from "node:assert/strict";
import { autoZoomPath, escapeSourceBlit, plateFrame, zoomEscape } from "../src/fractal-view.js";
import { autoZoomTarget, presetById } from "../src/fractals.js";
import { position, distance, rate, viewAt, zoomCap } from "../src/zoom-runtime.js";
import { ZoomPlayer } from "../src/zoom-player.js";

function harness(at = position(), start = presetById("mandelbrot", "classic"), id = "mandelbrot") {
  const work = [];
  const draws = [];
  const errors = [];
  const context = {
    drawImage(source,...rect) { draws.push({source,rect,alpha:this.globalAlpha}); },
    setTransform() {},
  };
  const canvas = { width: 1920, height: 1080, getContext: () => context };
  const path = autoZoomPath(start,autoZoomTarget(id,start));
  const player = new ZoomPlayer({
    canvas, path, at,
    initial: {canvas: {width: 3840, height: 2160}, view: viewAt(path, at), cap: 48},
    home: start, base: 48, speed: 50, now: 0,
    render: view => ({preset:view,fractalId:id,paletteId:"classic"}),
    fail: error => errors.push(error),
    makeCanvas: () => ({getContext: () => context}),
    pool: {
      run(job, tile, done, fail) {work.push({job,tile,done,fail});},
      cancel() {},
    },
  });
  return {player,work,draws,errors};
}
const dest = {width:1920,height:1080};

const classic = presetById("mandelbrot", "classic");
for (const [id, name, start] of [
  ["mandelbrot", "Mini", presetById("mandelbrot", "mini")],
  ["burning", "Mast", presetById("burning", "mast")],
  ["mandelbrot", "manual", zoomEscape(classic, 1e6, 960, 540, 1920, 1080, classic.scale)],
]) {
  test(`${name} plans a bounded, fully sampled pan interval`, () => {
    const {player} = harness(position(), start, id);
    player.frame(0, dest);
    const {width, height, view, at, span} = player.pending;
    assert.ok(width <= 3200 && height <= 1800 && width * height <= 5760000, `${width}×${height}`);
    assert.ok(span > 0 && span < .25);
    assert.ok(distance(at, position()) <= .4 * rate(50), "do not assume 800ms initial coverage");
    for (let i = 0; i <= 10; i++) {
      const camera = viewAt(player.path, at, span * i / 10);
      const crop = escapeSourceBlit(plateFrame(view, width, height), camera, 1920, 1080);
      assert.ok(crop.sw >= 1920 && crop.sh >= 1080);
      assert.ok(crop.dw >= 1919.99 && crop.dh >= 1079.99);
    }
  });
}

test("a 16ms Mini producer bridges the opening without waiting for the cold forecast", () => {
  const {player, work, draws, errors} = harness(position(), presetById("mandelbrot", "mini"));
  for (let ms = 0; ms <= 512; ms += 16) {
    work.shift()?.done(ms);
    draws.length = 0;
    player.frame(ms, dest);
    assert.deepEqual(errors, []);
    assert.ok(Math.abs(distance(player.displayed, position()) - rate(50) * ms / 1000) < 1e-9, `held at ${ms}ms`);
    assert.ok(draws.length > 0);
    assert.ok(player.future.length <= 2 && work.length <= 1);
    if (player.future.length === 2) assert.ok(distance(player.future[1].at, player.future[0].at) > 0);
    if (player.pending) assert.ok(player.pending.width <= 3200 && player.pending.height <= 1800);
  }
  assert.ok(player.history.frames.slice(2).every(frame => frame.density >= 1));
});

test("a missed Mini pan holds the last displayed depth until the producer catches up", () => {
  const {player, work, draws, errors} = harness(position(), presetById("mandelbrot", "mini"));
  player.frame(0, dest);
  const shown = player.frame(16, dest);
  const held = player.displayed;
  draws.length = 0;
  for (const ms of [60, 200, 390]) {
    assert.deepEqual(player.frame(ms, dest), shown);
    assert.deepEqual(errors, []);
    assert.deepEqual(player.displayed, held);
    assert.equal(player.history.frames.at(-1).density, 0);
    assert.equal(player.history.frames.at(-1).travel, 0);
    assert.ok(Math.abs(distance(player.clock.at, position()) - rate(50) * ms / 1000) < 1e-9);
  }
  assert.equal(draws.length, 0);
  work.shift().done(400);
  player.frame(400, dest);
  assert.deepEqual(errors, []);
  assert.ok(Math.abs(distance(player.displayed, position()) - .4 * rate(50)) < 1e-9);
  assert.ok(player.history.frames.at(-1).density >= 1);
  assert.deepEqual(player.view, viewAt(player.path, player.clock.at));
  for (const ms of [800, 1200]) {
    work.shift().done(ms);
    player.frame(ms, dest);
    assert.ok(Math.abs(distance(player.displayed, position()) - ms * rate(50) / 1000) < 1e-9);
    assert.ok(player.history.frames.at(-1).density >= 1);
  }
});

test("reject excessive canvas edge or area before allocating a zoom surface", () => {
  for (const size of [{width: 12000, height: 1080}, {width: 5000, height: 4000}]) {
    const {player, errors, work} = harness();
    player.frame(0, size);
    assert.equal(work.length, 0);
    assert.match(errors[0].message, /render budget/);
  }
});

test("a disjoint opening cannot wait past source exhaustion", () => {
  const {player, errors} = harness(position(), presetById("mandelbrot", "mini"));
  const start = player.frame(0, dest);
  assert.deepEqual(player.frame(100, dest), start);
  assert.equal(errors.length, 0);
  assert.deepEqual(player.frame(60000, dest), start);
  assert.equal(errors.length, 1);
  assert.equal(player.failed, true);
});

test("monitor includes first-frame travel and splits speed changes at input time", () => {
  const {player, draws} = harness(position(12n, .99));
  const base = 60 * Math.log2(1.005) / 1000;
  const fast = base * Math.exp(50 / 28);
  const slow = base * Math.exp(-49 / 28);
  let total = 0;
  let last = 0;
  function check(now, speed, delta) {
    player.frame(now, dest);
    total += delta;
    const sample = player.history.frames.at(-1);
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
    near(sample.travel, delta);
    assert.equal(sample.speed, speed);
    assert.equal(sample.gap, now - last);
    assert.equal(sample.age, now);
    assert.equal(sample.ready, 0);
    assert.deepEqual([sample.width, sample.height], [1920, 1080]);
    const [, , sw, sh] = draws.at(-1).rect;
    near(sw, 3840 / 2 ** total);
    near(sh, 2160 / 2 ** total);
    near(sample.density, Math.min(sw / 1920, sh / 1080));
    last = now;
  }
  player.clock.change(8, 100, false);
  check(16, 100, 8 * base + 8 * fast);
  check(32, 100, 16 * fast);
  player.clock.change(42, 1, false);
  check(82, 1, 10 * fast + 40 * slow);
  assert.equal(player.history.gaps, 1);
  assert.equal(player.history.soft, 0);
  check(15082, 1, 15000 * slow);
  assert.equal(player.history.soft, 1);
});

test("400ms producer fills two future slots before 100 handoffs without unbounded buffering", () => {
  const { player, work } = harness();
  let handoffs = 0;
  let pending = null;
  let deadline;
  let current;
  for (let tick = 0; tick < 6000 && handoffs < 100; tick++) {
    const ms = tick * 1000 / 60;
    if (pending && ms >= deadline) {
      pending.done(ms);
      pending = null;
    }
    const ready = player.future.length;
    player.frame(ms, dest);
    if (current && current !== player.current) {
      if (handoffs >= 5) assert.equal(ready, 2);
      handoffs++;
    }
    current = player.current;
    if (!pending && work.length) {
      pending = work.shift();
      deadline = ms + 400;
    }
    assert.ok(player.future.length <= 2);
    assert.ok(work.length <= 1);
  }
  assert.equal(handoffs, 100);
  assert.equal(player.history.soft, 0);
});

test("partial image overlays a complete picture and stale work is closed on resize, pause and reset", () => {
  const {player, work, draws} = harness();
  player.current.canvas = {...dest};
  let closed = 0;
  const bitmap = {close() {closed++;}};
  player.frame(0, dest);
  const first = work.shift();
  first.tile({x:0,y:0,width:first.job.width,height:350}, {bitmap,backend:"gpu"});
  draws.length = 0;
  player.frame(10,dest);
  assert.equal(draws[0].source,player.current.canvas);
  assert.ok(draws.length > 1);
  assert.ok(draws.slice(1).every(d => d.source === player.pending.canvas));
  assert.ok(draws.at(-1).alpha < .1, "the progressive edge must fade into the underlying plate");
  player.frame(20,{width:2000,height:1080});
  const second = work.shift();
  player.pause(25);
  player.frame(30,dest);
  player.dispose();
  const before = draws.length;
  for (const previous of [first,second,...work]) {
    previous.tile({x:0,y:0},{bitmap});
    previous.done(100);
    previous.fail(new Error("obsolete"));
  }
  assert.equal(draws.length, before);
  assert.equal(player.future.length,0);
  assert.equal(closed,2+work.length+1);
});

test("a late band cannot expose an isolated horizontal seam before the preceding tiles arrive", () => {
  const {player,work,draws} = harness();
  player.current.canvas = {...dest};
  player.frame(0,dest);
  const {job,tile} = work[0];
  const bitmap = {close() {}};
  tile({x:0,y:300,width:job.width,height:300},{bitmap,backend:"gpu"});
  draws.length = 0;
  player.frame(10,dest);
  assert.equal(draws.length,1);
  tile({x:0,y:0,width:job.width,height:300},{bitmap,backend:"gpu"});
  draws.length = 0;
  player.frame(20,dest);
  const last = draws.at(-1);
  assert.equal(last.source,player.pending.canvas);
  assert.ok(Math.abs(last.rect[1] + last.rect[3] - 600) < 1e-7);
  assert.equal(player.ctx.globalAlpha,1);
});

test("future tiles never flash then disappear between completion and handoff", () => {
  const {player, work, draws} = harness();
  player.frame(0, dest);
  const base = player.current.canvas;
  const next = player.pending.canvas;
  const {job, tile, done} = work[0];
  const band = (y, height) => tile({x: 0, y, width: job.width, height}, {bitmap: {close() {}}});
  function only(ms, source) {
    draws.length = 0;
    player.frame(ms, dest);
    assert.equal(draws.length, 1);
    assert.equal(draws[0].source, source);
  }
  band(0, 700);
  only(350, base);
  band(700, job.height - 700);
  done(400);
  only(410, base);
  only(790, base);
  only(810, next);
  only(830, next);
});

test("pause refines a 1.6× view spatially without stretching the iteration palette", () => {
  const at = position(0n, Math.log2(1.6));
  for (const previous of [48, 192]) {
    const {player, work} = harness(at);
    player.current.cap = previous;
    player.pause(0);
    const shown = player.frame(0, dest);
    const {job, done} = work[0];
    assert.equal(job.cap, Math.max(previous, zoomCap("mandelbrot", 48, Math.log2(1.6))));
    assert.deepEqual(job.preset, shown);
    assert.equal(job.height, 1350);
    assert.equal(job.width, 2400);
    done(100);
    assert.deepEqual(player.frame(100, dest), shown);
    assert.equal(player.history.frames.at(-1).density, 1.25);
    player.resume(200);
    player.frame(300, dest);
    assert.ok(player.history.frames.at(-1).density > 1);
  }
});

// Keep coordinate tags instead of RGBA, and blend the feathered rows
// against the previous view using nearest-neighbor sampling.
function pixelCanvas(width, height) {
  const pixels = new Float64Array(width * height);
  const ctx = {
    globalAlpha: 1,
    setTransform() {},
    drawImage(source, ...args) {
      const [sx, sy, sw, sh, dx, dy, dw, dh] = args.length === 2
        ? [0, 0, source.width, source.height, ...args, source.width, source.height]
        : args.map((n, i) => i < 4 ? n : Math.round(n));
      for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
        const i = (dy + y) * width + dx + x;
        const row = Math.floor(sy + (y + .5) * sh / dh);
        const col = Math.floor(sx + (x + .5) * sw / dw);
        const value = source.pixels[row * source.width + col];
        pixels[i] += this.globalAlpha * (value - pixels[i]);
      }
    },
  };
  return {width, height, pixels, getContext: () => ctx};
}

test("out-of-order edge tiles reconstruct every coordinate and retain completed rows", () => {
  const width = 52, height = 216;
  for (const flipY of [false, true]) {
    const {player, work, errors} = harness();
    player.path.start.flipY = player.current.view.flipY = flipY;
    player.current.canvas = pixelCanvas(width, height);
    player.canvas = pixelCanvas(width, height);
    player.ctx = player.canvas.getContext("2d");
    player.makeCanvas = () => pixelCanvas(width * 1.25, height * 1.25);
    player.pause(0);
    const frame = ms => player.frame(ms, {width, height});
    frame(0);
    const {job, tile, done} = work[0];
    assert.equal(job.preset.flipY, flipY);
    const code = (x, y) => 1 + x + job.width * (flipY ? job.height - 1 - y : y);
    function send(x, y) {
      const w = Math.min(23, job.width - x), h = Math.min(100, job.height - y);
      const pixels = Array.from({length: w * h}, (_, i) => code(x + i % w, y + Math.floor(i / w)));
      tile({x, y, width: w, height: h}, {bitmap: {width: w, height: h, pixels, close() {}}});
    }
    const output = player.canvas.pixels;
    for (const x of [46, 0, 23]) send(x, 100);
    send(23, 0);
    send(0, 0);
    frame(10);
    assert.ok(output.every(value => value === 0));
    send(46, 0);
    frame(20);
    assert.equal(output[0], code(0, 0));
    assert.ok(output[159 * width] > 0 && output[159 * width] < code(0, 199));
    assert.equal(output[160 * width], 0);
    send(46, 200);
    frame(30);
    assert.equal(output[0], code(0, 0));
    send(23, 200);
    send(0, 200);
    done(40);
    frame(50);
    assert.deepEqual(errors, []);
    assert.ok(player.current.canvas.pixels.every((value, i) => value === code(i % job.width, Math.floor(i / job.width))));
    const sample = n => Math.floor((n + .5) * 1.25);
    assert.ok(output.every((value, i) => value === code(sample(i % width), sample(Math.floor(i / width)))));
  }
});

test("late jobs, pauses and resume do not adjust speed, retaining depth beyond the old fade", () => {
  const origin = position(33238n);
  const {player,work} = harness(origin);
  player.frame(0,dest);
  player.frame(1200,dest);
  player.pause(1200);
  player.frame(11200,dest);
  player.resume(11200);
  const view = player.frame(12200,dest);
  assert.ok(view.scaleExp < -33236);
  assert.ok(Math.abs(distance(player.clock.at,origin)-2.2*rate(50)) < 1e-9);
  assert.ok(work.at(-1).job.cap > 3700000);
});

test("total backend failure holds the last displayed depth for explicit retry", () => {
  const {player,errors,work} = harness();
  player.frame(5,dest);
  const shown = player.frame(78,dest);
  work[0].fail(new Error("no allocation"));
  assert.equal(errors.length,1);
  assert.deepEqual(player.frame(3456,dest),shown);
  player.resume(3456);
  player.frame(3457,dest);
  assert.equal(work.length,2);
});

test("reuse initial sampling headroom and avoid amplifying a slow producer's workload", () => {
  const {player,work} = harness();
  player.frame(0, dest);
  assert.ok(player.pending.at.fraction > 0);
  assert.ok(work[0].job.height < 1500);
  work[0].done(1500);
  player.frame(1500, dest);
  assert.ok(work[1].job.height <= 1800);
  assert.ok(distance(player.pending.at,player.clock.at) > 0);
});

test("stop when only a single source pixel remains instead of reporting fictitious progress", () => {
  const {player, errors} = harness();
  const view = player.frame(0,dest);
  const held = player.frame(60000,dest);
  assert.deepEqual(held,view);
  assert.equal(errors.length,1);
  assert.equal(player.failed,true);
});

test("retry at the last usable pixel waits for a replacement and resumes without catch-up", () => {
  const {player, work, errors} = harness();
  const lastUsable = 1000 * Math.log2(2160) / rate(50) - 1;
  const shown = player.frame(lastUsable, dest);
  const held = player.displayed;
  player.frame(lastUsable + 16, dest);
  assert.equal(errors.length, 1);
  player.resume(30000);
  assert.deepEqual(player.frame(30016, dest), shown);
  const replacement = player.pending;
  assert.equal(errors.length, 1, "the retry must not exhaust the old source again");
  assert.deepEqual(replacement.at, held);
  assert.ok(replacement.span > 0);
  player.clock.change(30100, 100, player.clock.paused);
  assert.deepEqual(player.frame(30400, dest), shown);
  assert.equal(player.pending, replacement);
  assert.deepEqual(player.clock.at, held);
  work.at(-1).done(30500);
  player.frame(30510, dest);
  assert.equal(player.current, replacement);
  assert.equal(distance(player.displayed, held), 0);
  assert.ok(Math.abs(distance(player.pending.at, held) - replacement.span) < 1e-9);
  player.frame(30526, dest);
  assert.ok(Math.abs(distance(player.displayed, held) - .016 * rate(100)) < 1e-9);
  assert.equal(errors.length, 1);
});

test("replanning a resize prioritizes the new viewport, not a far future view", () => {
  const {player, work} = harness();
  player.frame(0,dest);
  work.shift().done(400);
  player.frame(405,dest);
  player.frame(420,{width:2300,height:1080});
  assert.equal(distance(player.pending.at,player.clock.at),0);
});

test("a wider viewport has a full backdrop but no claimed detail in uncovered strips", () => {
  const {player, work, draws} = harness();
  player.frame(0, dest);
  const wide = {width: 2600, height: 1080};
  for (const ms of [10, 100]) {
    draws.length = 0;
    player.frame(ms, wide);
    assert.deepEqual(draws[0].rect.slice(4), [0, 0, wide.width, wide.height]);
    assert.equal(draws[0].source, player.current.canvas);
    assert.ok(draws.at(-1).rect[4] > 0, "retain the correctly projected center");
    assert.equal(player.history.frames.at(-1).density, 0);
  }
  work.at(-1).done(110);
  draws.length = 0;
  player.frame(120, wide);
  assert.equal(draws.length, 1);
  assert.ok(player.history.frames.at(-1).density >= 1);
});
