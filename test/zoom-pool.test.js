import test from "node:test";
import assert from "node:assert/strict";
import { ZoomPool } from "../src/zoom-pool.js";
import { presetById } from "../src/fractals.js";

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
    postMessage({id}) {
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
