import test from "node:test";
import assert from "node:assert/strict";
import { autoZoomPath, escapeSourceBlit, plateFrame, scaleLog } from "../src/fractal-view.js";
import { autoZoomTarget, presetById } from "../src/fractals.js";
import {
  ZoomClock, rate, travel, position, distance, viewAt, outputSize, planPlate,
  History, Parallelism, zoomCap,
} from "../src/zoom-runtime.js";

const start = presetById("mandelbrot", "classic");
const path = autoZoomPath(start, autoZoomTarget("mandelbrot", start));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

test("clock tracks active seconds, independent of refresh, worker delay and foreground stalls", () => {
  for (const hz of [30, 60, 120]) for (const speed of [1, 50, 100]) {
    const clock = new ZoomClock(speed, 0);
    const expected = 60 * Math.log2(1.005) * Math.exp((speed - 50) / 28);
    for (let i = 1; i <= 10 * hz; i++) {
      const ms = 1000 * i / hz;
      if (ms > 4000 && ms < 4250) continue;
      near(distance(clock.tick(ms), position()), expected * ms / 1000);
    }
    if (speed === 50) near(distance(clock.at, position()), 4.31730084252);
    for (const delay of [100, 400, 1200]) near(travel(speed, delay), expected * delay / 1000);
    clock.change(10005, 1, true);
    clock.change(20005, 100, false);
    near(distance(clock.tick(21005), position()), expected * 10.005 + rate(100));
    clock.change(21010, 1, false);
    near(distance(clock.tick(21020), position()), expected * 10.005 + rate(100) * 1.005 + rate(1) * .01);
  }
});

test("large integer depth never consumes a fractional step", () => {
  const origin = position(2n ** 54n);
  const clock = new ZoomClock(50, 0, origin);
  for (let i = 1; i <= 1000; i++) {
    near(distance(clock.tick(i * 1000 / 60), origin), i * Math.log2(1.005));
  }
  assert.ok(zoomCap("mandelbrot", 48, Math.log2(10) * 12000) > 4000000);
  assert.ok(zoomCap("julia", 48, 200) > 16384);
});

test("restarting at a deep pin preserves its absolute exponent and both coordinate words", () => {
  const view = viewAt(path,position(39864n,.25));
  const pin = {x:view.centerX,y:view.centerY,xLo:view.centerXLo,yLo:view.centerYLo};
  const continued = autoZoomPath(view,pin);
  for (const n of [0, .125, 6, 801]) {
    const next = viewAt(continued,position(0n,n));
    near(scaleLog(next),scaleLog(view)-n);
    assert.equal(next.centerXLo,pin.xLo);
    assert.equal(next.centerYLo,pin.yLo);
  }
});

test("1080 rows at minimum, DPR and aspect preserved within rounding error", () => {
  for (const [width, height, dpr] of [[1447,816,1],[1920,1080,1],[1920,1080,2],[390,610,1],[810,360,2]]) {
    const out = outputSize({width, height, dpr});
    assert.ok(out.height >= Math.max(1080, height * dpr));
    assert.ok(Math.abs(width / height * out.height - out.width) <= 1);
  }
});

test("plate padding includes the actual camera travel before handoff, including deep precision", () => {
  const dest = { width: 1920, height: 1080 };
  for (const n of [0, 2, 6, 31, 900, 33237, 39864]) {
    const at = position(BigInt(n));
    const plan = planPlate(path, at, dest, 50, 400);
    const plate = plateFrame(plan.view, plan.width, plan.height);
    for (let i = 0; i <= 20; i++) {
      const view = viewAt(path, at, plan.span * i / 20);
      const crop = escapeSourceBlit(plate, view, 1920, 1080);
      assert.ok(crop.sw >= 1920 && crop.sh >= 1080);
      near(crop.dw, 1920);
      near(crop.dh, 1080);
    }
  }
});

test("history detects all four gaps and three detail misses, remains bounded", () => {
  const history = new History(60);
  for (let n = 1; n <= 120; n++) {
    history.add({gap: n % 30 ? 1000/60 : 50, density: n % 40 ? 1 : .99});
  }
  assert.equal(history.frames.length, 60);
  assert.equal(history.gaps, 4);
  assert.equal(history.soft, 3);
  assert.equal(history.frames.at(-1).gap, 50);
});

test("worker width adapts to a fourfold throughput change within 20 completions", () => {
  const pool = new Parallelism(3);
  for (const capacities of [[1,1.8,2.5],[.625,.45,.35],[1,1.8,2.5]]) {
    for (let i = 0; i < 20; i++) {
      const width = pool.width;
      pool.record(width, width * 1000 / capacities[width - 1]);
      assert.ok(pool.width > 0 && pool.width <= 3);
    }
    assert.ok(capacities[pool.width - 1] >= .9 * Math.max(...capacities));
  }
});
