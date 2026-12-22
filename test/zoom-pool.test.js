import test from "node:test";
import assert from "node:assert/strict";
import { ZoomPool } from "../src/zoom-pool.js";
import { presetById } from "../src/fractals.js";
import { tileRenderer } from "../src/zoom-tiles.js";

const job = {
  fractalId: "mandelbrot", preset: presetById("mandelbrot", "classic"),
  width: 53, height: 43, cap: 48, paletteId: "classic",
};

function install(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  globalThis[name] = value;
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
}

function workers(t, limit) {
  const state = {pending: [], attempts: 0, terminated: 0};
  install(t, "Worker", class {
    constructor() {
      if (++state.attempts > limit) throw new Error("worker refused");
    }
    postMessage({id,tile}) {
      state.last = tile;
      const deliver = this.onmessage;
      state.pending.push(bitmap => deliver({data: {id, bitmap, backend: "gpu"}}));
    }
    terminate() { state.terminated++; }
  });
  return state;
}

for (const limit of [1, 2]) test(`backing off to ${limit} worker(s) completes unposted tiles exactly once`, t => {
  const state = workers(t, limit);
  const pool = new ZoomPool(5);
  const width = 8195, height = 233;
  const coverage = new Uint8Array(width * height);
  const errors = [];
  let done = 0;
  pool.run({...job, width, height}, tile => {
    for (let y = tile.y; y < tile.y + tile.height; y++) {
      for (let x = tile.x; x < tile.x + tile.width; x++) coverage[y * width + x]++;
    }
  }, () => done++, error => errors.push(error));
  while (state.pending.length) state.pending.shift()();
  assert.deepEqual(errors, []);
  assert.equal(done, 1);
  assert.equal(state.attempts, limit + 1);
  assert.equal(state.terminated, 0);
  assert.ok(pool.capacity.width >= 1 && pool.capacity.width <= limit);
  assert.ok(coverage.every(n => n === 1));
});

test("pool cancellation closes late bitmaps without disturbing the next run", t => {
  const state = workers(t, 2);
  const pool = new ZoomPool(3);
  let closed = 0, done = 0, received = 0;
  pool.run(job, assert.fail, assert.fail, assert.fail);
  const late = state.pending.shift();
  pool.cancel();
  assert.equal(state.terminated, 1);
  pool.run(job, () => received++, () => done++, assert.fail);
  late({close() { closed++; }});
  assert.equal(closed, 1);
  assert.equal(received, 0);
  state.pending.shift()();
  assert.equal(received, 1);
  assert.equal(done, 1);
});

test("failure to allocate even one worker is reported once", t => {
  workers(t, 0);
  const errors = [];
  new ZoomPool(3).run(job, assert.fail, assert.fail, error => errors.push(error.message));
  assert.deepEqual(errors, ["worker refused"]);
});

test("a cold deep request cannot inherit a hundred-row shallow tile", t => {
  const state = workers(t,1);
  const pool = new ZoomPool(2);
  pool.run({...job,width:3000,height:1600,cap:10698},assert.fail,assert.fail,assert.fail);
  assert.equal(state.last.height,1);
  pool.cancel();
});

test("worker closes a rejected GPU transfer and recomputes the same tile as CPU pixels", async t => {
  let rejected = 0, closed = 0;
  const replies = [];
  // Only the GPU and message transport are simulated; run the real worker
  // handler and compare its fallback to an independently rendered CPU tile.
  const gl = new Proxy({
    createShader: () => ({}),
    getShaderParameter: () => true, getProgramParameter: () => true,
    getExtension: () => null, isContextLost: () => false,
    NO_ERROR: 0, getError: () => 0,
  }, {get: (target, key) => target[key] ?? (() => {})});
  install(t, "OffscreenCanvas", class {
    getContext() { return gl; }
    transferToImageBitmap() { return {close() { closed++; }}; }
  });
  install(t, "self", {
    postMessage(message, transfers) {
      if (message.bitmap) {
        rejected++;
        throw new Error("bitmap transfer refused");
      }
      replies.push({message, transfers});
    },
  });
  await import("../src/zoom-tile-worker.js");
  const tile = {x: 3, y: 5, width: 22, height: 15};
  await self.onmessage({data: {id: 7, job, tile}});
  assert.equal(rejected, 1, "the simulated GPU must reach bitmap transfer");
  assert.equal(closed, 1, "release the bitmap after transfer refusal");
  assert.equal(replies.length, 1);
  const {message, transfers} = replies[0];
  assert.equal(message.id, 7);
  assert.equal(message.backend, "cpu");
  assert.equal(transfers[0], message.pixels.buffer);
  const cpu = await tileRenderer(job);
  assert.deepEqual(message.pixels, cpu(tile).pixels);
});
