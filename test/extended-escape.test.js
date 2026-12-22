import assert from "node:assert/strict";
import test from "node:test";
import { extendedSampler } from "../src/extended-escape.js";
import { autoZoomTarget, escapeValue, presetById } from "../src/fractals.js";
import { deepCenter } from "../src/precision.js";

// Independent, direct fixed-point iteration. All input doubles in these grids
// are exactly representable at 320 bits, including the low words and offsets.
function direct(pin, dx, dy, cap) {
  const fixed = (v) => BigInt(v * 2 ** 320);
  const cx = fixed(pin.centerX) + fixed(pin.centerXLo) + fixed(dx);
  const cy = fixed(pin.centerY) + fixed(pin.centerYLo) + fixed(dy);
  let x = 0n;
  let y = 0n;
  for (let i = 0; i < cap; i++) {
    if (x * x + y * y > 4n << 640n) return i;
    [x, y] = [((x * x - y * y) >> 320n) + cx, ((x * y) >> 319n) + cy];
  }
  return cap;
}

function view(id, presetId, scaleExp, params = {}) {
  const preset = { ...presetById(id, presetId), ...params };
  return { ...preset, ...deepCenter(autoZoomTarget(id, preset), 0, 0), scale: 1, scaleExp };
}

test("three exact Mandelbrot boundary pins agree with 5×5 fixed-point grids at 10²⁰×", () => {
  const cap = 256;
  const scale = 2.6e-20;
  const pixel = scale / 1080;
  const counts = new Set();
  for (const [centerX, centerXLo, centerY, centerYLo] of [
    [-2, 1e-24, 0, 0],
    [0, 2e-24, 1, -1e-24],
    [0, -3e-24, -1, 1e-24],
  ]) {
    const pin = { pinned: true, centerX, centerXLo, centerY, centerYLo, scale };
    const sample = extendedSampler("mandelbrot", pin, cap);
    for (let j = -2; j <= 2; j++) {
      for (let i = -2; i <= 2; i++) {
        const expected = direct(pin, i * pixel, j * pixel, cap);
        assert.deepEqual(sample(i * pixel, j * pixel), { iteration: expected, basin: -1 });
        counts.add(expected);
      }
    }
    const center = sample(0, 0);
    assert.notDeepEqual(sample(-pixel, 0), center);
    assert.notDeepEqual(sample(0, pixel), center);
  }
  assert.ok(counts.has(cap) && counts.size > 4);
});

test("even a pin equal to the published seahorse words is not retargeted", () => {
  const cap = 15000;
  const pin = { ...view("mandelbrot", "classic", -150), pinned: true };
  const expected = direct(pin, 0, 0, cap);
  assert.ok(expected < cap);
  assert.equal(extendedSampler("mandelbrot", pin, cap)(0, 0).iteration, expected);
});

// Independent Python Decimal oracle (155 digits): solve z64 − z63 = 0,
// L = 2z63, D = dz63/dc. At n = floor((-exp - 200) / log2(|L|))
// start at z63 + (D + 1/(L-1)) L^n (column + row * i) 2^(exp-11), leaving
// ~190 bits before the nonlinear region. Iterate z²+c directly to |z|>2.
// The final column is the vertical neighbor of the first sample.
for (const [depth, exp, expected] of [
  [10010, -33252, [3444442, 3444345, 3444326, 3444258, 3444210, 3444398]],
  [12000, -39862, [4129214, 4129097, 4129040, 4128995, 4129028, 4129153]],
  [13000, -43184, [4473436, 4473241, 4473207, 4473497, 4473103, 4473349]],
]) {
  test(`new seahorse samples at 10^${depth} match the high-precision oracle across batches`, () => {
    const cap = 4500000;
    const scale = 2 ** (Math.log2(2.6) - Math.log2(10) * depth - exp);
    for (const batchSize of [undefined, 7]) {
      const preset = { ...view("mandelbrot", "classic", exp), scale, batchSize };
      const sample = extendedSampler("mandelbrot", preset, cap);
      assert.equal(sample(0, 0).iteration, cap);
      for (const [index, value] of expected.entries()) {
        const [dx, dy] = index === 5 ? [1, 1] : [index + 1, 0];
        const { iteration, basin } = sample(dx / 2048, dy / 2048);
        assert.equal(basin, -1);
        assert.ok(Math.abs(iteration - value) <= 2, `${iteration} vs ${value}`);
      }
    }
  });
}

test("Julia and Burning Ship stay on their repelling cycles past double-double precision", () => {
  for (const [id, presetId] of [["julia", "rabbit"], ["burning", "ship"]]) {
    let last = 0;
    for (const exp of [-120, -240, -1250]) {
      const sample = extendedSampler(id, view(id, presetId, exp), 20000);
      assert.deepEqual(sample(0, 0), { iteration: 20000, basin: -1 });
      const exterior = [sample(0.25, 0), sample(0, -0.25), sample(-0.25, 0.25)];
      const first = Math.min(...exterior.map((s) => s.iteration));
      assert.ok(first > last && first < 20000, `${id} ${exp}: ${first}`);
      last = first;
    }
  }
});

test("a Julia reference on the bailout circle cannot skip a pixel already outside", () => {
  for (const pinned of [false, true]) {
    const preset = { centerX: 2, centerY: 0, cx: -2, cy: 0, scale: 1, scaleExp: -1250, pinned };
    const sample = extendedSampler("julia", preset, 256);
    assert.deepEqual(sample(0.25, 0), { iteration: 0, basin: -1 });
    assert.equal(sample(0, 1).iteration, 0);
    assert.equal(sample(0, 0).iteration, 256);
    assert.equal(sample(-0.25, 0).iteration, 256);
  }
  const outside = view("julia", "rabbit", -1250, { cx: -3, cy: 0 });
  assert.equal(extendedSampler("julia", outside, 256)(0, 0).iteration, 0);
});

test("tangential Julia offsets keep their squared distance from the unit circle", () => {
  // With c=0, |z_n|²=(1+2^-2500)^(2^n) for z_0=1+i*2^-1250.
  // At n=2500 this is just below e; at n=2501 it exceeds 4.
  for (const pinned of [true, false]) {
    const preset = { centerX: 1, centerY: 0, cx: 0, cy: 0, scale: 1, scaleExp: -1250, pinned };
    const sample = extendedSampler("julia", preset, 3000);
    assert.deepEqual(sample(0, 1), { iteration: 2501, basin: -1 });
    assert.equal(sample(0, 1.25).iteration, 2500); // log(|z₂₅₀₀|²) ≈ 1.5625 > log(4)
    assert.equal(sample(0, -0.5).iteration, 2503);
    assert.equal(sample(-0.25, 0).iteration, 3000);
    assert.equal(sample(0.25, 0).iteration, 1252);
    const rotated = { ...preset, centerX: 0, centerY: -1, batchSize: 7 };
    assert.equal(extendedSampler("julia", rotated, 3000)(1, 0).iteration, 2501);
    assert.equal(extendedSampler("burning", rotated, 3000)(1, 0).iteration, 2501);
    const atBailout = extendedSampler("julia", { ...preset, centerX: 2 }, 3000);
    assert.equal(atBailout(0, 0).iteration, 1);
    assert.equal(atBailout(0, 1).iteration, 0);
  }
});

test("a local Julia orbit retains a quadratic pixel term at its first iterate", () => {
  const pin = { pinned: true, centerX: 0, centerY: 0, cx: 2, cy: 0, scale: 1, scaleExp: -1250 };
  const sample = extendedSampler("julia", pin, 256);
  assert.equal(sample(1, 0).iteration, 1); // 2 + 2^-2500
  assert.equal(sample(0, 1).iteration, 2); // 2 - 2^-2500
});

test("Newton offsets near plain and bent poles survive overflow and underflow", () => {
  for (const bend of [{}, { px: 0.1, py: -0.05 }]) {
    let last = 0;
    for (const exp of [-128, -256, -1200]) {
      const sample = extendedSampler("newton", view("newton", "pinch", exp, bend), 10000);
      const ring = Array.from({ length: 12 }, (_, i) => sample(Math.cos(i * Math.PI / 6), Math.sin(i * Math.PI / 6)));
      assert.equal(new Set(ring.map((s) => s.basin)).size, 3);
      assert.ok(ring.every((s) => s.iteration > last && s.iteration < 10000));
      last = ring[0].iteration;
    }
  }
});

test("Newton pins use the ordinary first-step convergence and pole conventions", () => {
  for (const [centerX, centerY] of [[1, 0], [-0.5, 0.866], [0, 0], [0.5, 0.5]]) {
    const pin = { centerX, centerY, pinned: true, scale: 1e-33 };
    const sample = extendedSampler("newton", pin, 500);
    assert.deepEqual(sample(0, 0), escapeValue("newton", pin, centerX, centerY, 500));
  }
});

test("arbitrary Mandelbrot pins still resolve both sides of the former exponent floor", () => {
  for (const scaleExp of [-33238, -33239]) {
    const pin = { pinned: true, centerX: -2, centerY: 0, scaleExp, scale: 1 };
    const cap = 2 ** 32 + 1;
    const sample = extendedSampler("mandelbrot", pin, cap);
    assert.equal(sample(-1, 0).iteration, 1);
    assert.equal(sample(0, 1).iteration, 1);
    assert.equal(sample(1, 0).iteration, cap);
    const bulb = extendedSampler("mandelbrot", { ...pin, centerX: -1 }, cap);
    assert.equal(bulb(0.25, 0.25).iteration, cap);
  }
});

test("a coordinate just below a power of two keeps all its binary digits", () => {
  const pin = { centerX: -2, centerY: 0, centerXLo: 2 ** -73, pinned: true, scale: 1e-20 };
  const sample = extendedSampler("mandelbrot", pin, 80);
  const inside = -pin.centerXLo * (1 - 2 ** -53);
  assert.equal(sample(inside, 0).iteration, direct({ ...pin, centerYLo: 0 }, inside, 0, 80));
});

test("unsafe exponents, invalid offsets and unsafe caps fail explicitly", () => {
  const v = view("mandelbrot", "classic", -125);
  assert.throws(() => extendedSampler("mandelbrot", { ...v, scaleExp: -(2 ** 53) }, 100), RangeError);
  assert.throws(() => extendedSampler("mandelbrot", v, 2 ** 53), RangeError);
  assert.throws(() => extendedSampler("mandelbrot", v, 100)(NaN, 0), RangeError);
});
