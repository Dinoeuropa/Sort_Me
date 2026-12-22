import assert from "node:assert/strict";
import test from "node:test";
import { escapeBand, presetById, FRACTALS, autoZoomTarget } from "../src/fractals.js";
import { autoZoomPath, gpuDepthMode, scaleLog } from "../src/fractal-view.js";
import { planPlate, position, zoomCap } from "../src/zoom-runtime.js";
import { paintEscape, paletteWindow } from "../src/palettes.js";
import { TileCursor, tileRenderer, cpuPreset } from "../src/zoom-tiles.js";
import { ZoomPool } from "../src/zoom-pool.js";

const job = {
  fractalId: "mandelbrot", preset: presetById("mandelbrot", "classic"),
  width: 53, height: 43, cap: 48, paletteId: "classic",
};

test("changing strip sizes mid-row cannot skip or overwrite any pixel", () => {
  const cursor = new TileCursor(53, 43);
  const tiles = [];
  const counts = new Uint8Array(53 * 43);
  let tile;
  while ((tile = cursor.next(tiles.length % 3 ? 9 : 5, tiles.length % 2 ? 20 : 14))) tiles.push(tile);
  for (const {x,y,width,height} of tiles.reverse()) {
    assert.ok(x + width <= 53 && y + height <= 43);
    for (let j = y; j < y + height; j++) for (let i = x; i < x + width; i++) counts[j*53+i]++;
  }
  assert.ok(counts.every(n => n === 1));
});

test("CPU tiles reconstruct exact flipped and unflipped images after GPU failure", async () => {
  for (const flipY of [true, false]) {
    const preset = {...job.preset, flipY};
    const render = await tileRenderer({...job, preset}, () => { throw new Error("lost context"); });
    const image = new Uint8ClampedArray(53 * 43 * 4);
    const cursor = new TileCursor(53,43);
    const tiles = [];
    let tile;
    while ((tile = cursor.next(11, 23))) tiles.push(tile);
    for (const t of tiles.reverse()) {
      const {pixels} = render(t);
      for (let row = 0; row < t.height; row++) {
        image.set(pixels.subarray(row*t.width*4,(row+1)*t.width*4), ((row+t.y)*53+t.x)*4);
      }
    }
    const band = escapeBand(job.fractalId, preset, 53, 43, 48, 0, 43);
    assert.deepEqual(image, paintEscape("classic",band.iterations,band.basins,53,43,48));
  }
});

test("a lost GPU returns CPU pixels, not an empty transferable", async () => {
  const render = await tileRenderer(job, () => ({
    getContext: () => ({isContextLost: () => true}),
    transferToImageBitmap() { throw Error("invalid GPU"); },
  }));
  const result = render({x:0,y:0,width:53,height:2});
  assert.equal(result.pixels.length, 53*2*4);
  assert.equal(result.pixels[3], 255);
});

test("direct CPU jobs do not construct a perturbation reference for a subpixel low word", () => {
  const shallow = {...job.preset, centerXLo: 1e-17, centerYLo: 0};
  assert.equal(cpuPreset(shallow,1080).centerXLo, undefined);
  const deep = {...shallow, scale: 1e-16};
  assert.equal(cpuPreset(deep,1080),deep);
  assert.equal(cpuPreset({...shallow,scaleExp:-1100},1080).centerXLo,1e-17);
});

test("fixed transfer latency cannot shrink ordinary batches to one row per trip", () => {
  const pool = new ZoomPool(4);
  for (let i = 0; i < 100; i++) pool.tune(40, "cpu", 1920);
  assert.ok(pool.rows >= 32);
  for (let i = 0; i < 100; i++) pool.tune(40, "extended", 1920);
  assert.equal(pool.rows, 1);
});

test("iteration offsets beyond signed words survive palette fitting", () => {
  const start = 2 ** 32;
  const fit = paletteWindow([start, start+5, start+10], start+1000);
  assert.ok(fit.floor > 2 ** 31);
  assert.ok(fit.top >= start + 10);
});

async function samplePlate(id, n, pin) {
  const f = FRACTALS.find(f => f.id === id);
  const start = f.presets[0];
  const path = autoZoomPath(start, pin ?? autoZoomTarget(id, start));
  const at = position(BigInt(Math.floor(n)), n % 1);
  const {view,width,height,logScale} = planPlate(path, at, {width:1920,height:1080}, 50, 400);
  const cap = zoomCap(id, f.defaultDepth, scaleLog(start) - logScale);
  const preset = {...start, ...view, pinned:Boolean(pin)};
  const render = await tileRenderer({...job, fractalId:id, width, height, preset, cap});
  const tile = render({x:Math.floor(width/2)-8,y:Math.floor(height/2)-4,width:16,height:8});
  return {...tile, view};
}

test("seahorse detail survives the transition between the ordinary and far-depth iteration budgets", async () => {
  for (const n of [210, 300, 399, 401]) {
    const {pixels} = await samplePlate("mandelbrot",n);
    assert.ok(new Set(new Uint32Array(pixels.buffer)).size > 1, `flat tile at ${n}`);
  }
});

test("the CPU fallback preserves 10³⁰ center detail without rasterizing a full row for a small tile", async () => {
  const {pixels,backend} = await samplePlate("mandelbrot",30*Math.log2(10));
  assert.ok(new Set(new Uint32Array(pixels.buffer)).size > 1);
  assert.equal(backend,"extended");
});

test("an exact exterior pin can continue to two new views beyond the former Mandelbrot endpoint", async () => {
  const pin = {x:1, xLo:1e-24, y:.1, yLo:-1e-28};
  for (const n of [33252,33253]) {
    const {pixels,view,backend} = await samplePlate("mandelbrot",n,pin);
    assert.equal(view.centerXLo,pin.xLo);
    assert.equal(view.centerYLo,pin.yLo);
    assert.equal(backend,"extended");
    assert.ok(scaleLog(view) < -33238);
    assert.ok(pixels.every((v,i) => i % 4 !== 3 || v === 255));
  }
});

test("the production path preserves both pin words and uses a local reference at 10²⁰", async () => {
  const pin = {x:-2, xLo:1e-24, y:0, yLo:0};
  const {backend,view} = await samplePlate("mandelbrot",20*Math.log2(10),pin);
  assert.equal(view.centerXLo,pin.xLo);
  assert.equal(backend,"extended");
});

test("GPU availability cannot snap a nearby pin to the seahorse reference", async () => {
  const {x, y, xLo, yLo} = autoZoomTarget("mandelbrot", job.preset);
  const paint = () => ({
    getContext: () => ({isContextLost: () => false, getError: () => 0, NO_ERROR: 0}),
    transferToImageBitmap: () => ({}),
  });
  for (const scale of [2 ** -30, 2 ** -48]) {
    const preset = {centerX: x, centerY: y, centerXLo: xLo + .0009 * scale, centerYLo: yLo, scale, pinned: true};
    assert.equal(gpuDepthMode(preset, 1080), "deep");
    const render = await tileRenderer({...job, width: 1920, height: 1080, preset}, paint);
    const result = render({x: 959, y: 539, width: 2, height: 2});
    assert.equal(result.backend, "extended");
  }
});

test("new tiles at two depths beyond each preset floor and beyond the old seahorse iteration clamp", async () => {
  for (const [id,n] of [["julia",96],["burning",96],["newton",96],["mandelbrot",33252],["mandelbrot",39864]]) {
    const first = await samplePlate(id,n);
    const next = await samplePlate(id,n+.25);
    assert.ok(scaleLog(next.view) < scaleLog(first.view));
    assert.equal(next.view.centerX,first.view.centerX);
    assert.equal(next.view.centerY,first.view.centerY);
    assert.notDeepEqual(first.pixels,next.pixels,id);
    for (const {pixels} of [first,next]) {
      assert.ok(new Set(new Uint32Array(pixels.buffer)).size > 1,id);
    }
  }
});
