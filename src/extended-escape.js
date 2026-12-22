import { fixedToNumber } from "./deep-float.js";
import { autoZoomTarget, escapeValue } from "./fractals.js";
import { cycleDerivative, fixed, refine } from "./extended-reference.js";

const escaped = (iteration) => ({ iteration, basin: -1 });
const abs = (n) => n < 0n ? -n : n;

function isPresetTarget(id, preset) {
  if (preset.pinned === true || (id === "burning" && ("cx" in preset || "cy" in preset))) return false;
  const target = autoZoomTarget(id, preset);
  return preset.centerX === target.x && preset.centerY === target.y
    && (preset.centerXLo ?? 0) === target.xLo && (preset.centerYLo ?? 0) === target.yLo;
}

// On the seahorse tail the multiplier is only ~1.0067 in magnitude.
// Continuing linearly until a double's last bit would still leave thousands
// of steps per pixel. Convert the linearized coordinate w to an actual
// displacement F(w), using F(Lw) = L F(w) + F(w)² and F'(0) = 1.
function seahorseSeries(lx, ly) {
  const real = [0, 1];
  const imag = [0, 0];
  let px = lx;
  let py = ly;
  for (let k = 2; k <= 16; k++) {
    [px, py] = [px * lx - py * ly, px * ly + py * lx];
    const a = px - lx;
    const b = py - ly;
    const den = a * a + b * b;
    let x = 0;
    let y = 0;
    for (let j = 1; j < k; j++) {
      x += real[j] * real[k - j] - imag[j] * imag[k - j];
      y += real[j] * imag[k - j] + imag[j] * real[k - j];
    }
    real.push((x * a + y * b) / den);
    imag.push((y * a - x * b) / den);
  }
  return (u, v) => {
    let x = 0;
    let y = 0;
    for (let j = real.length - 1; j >= 1; j--) {
      const a = x + real[j];
      const b = y + imag[j];
      x = a * u - b * v;
      y = a * v + b * u;
    }
    return [x, y];
  };
}

// On the repeating part of a preset orbit each cycle is a rotation or
// reflection times a scalar. Jump only while the perturbation is tiny, leaving
// room for the initial derivative (~6200 at the seahorse), fold boundaries
// and the accumulated quadratic remainder. Store one cycle, not cap entries.
function periodic(id, view, reference, cap, batch) {
  const { bits, entry, period, cycle } = reference;
  const orbit = reference.orbit.map((v) => fixedToNumber(v, bits));
  // The Julia fixed point depends on c and need not be strictly inside
  // the bailout circle. A jump can move by up to 1024√2 · 2^-96 here;
  // allow more than that plus conversion error before skipping even z₀.
  if (id === "julia" && Math.hypot(orbit[0], orbit[1]) >= 2 - 16 * Number.EPSILON) {
    return localEscape(id, view, reference, cap, batch);
  }
  const growth = Math.log2(Math.hypot(fixedToNumber(cycle[0], bits), fixedToNumber(cycle[2], bits)));
  const exponent = view.scaleExp ?? 0;
  const local = Math.floor(Math.log2(view.scale));
  const depth = -exponent - local;
  // For |u|,|v| <= 1024 the seahorse start derivative puts |w| below
  // sqrt(2) * 1024 * 6300 / 2^31 < 0.005. Only use the fixed-parameter
  // series when the change in the parameter itself is below 2^-85.
  const series = id === "mandelbrot" && depth >= 96
    ? seahorseSeries(2 * orbit[entry * 2], 2 * orbit[entry * 2 + 1]) : null;
  const count = growth > 0 ? Math.floor((depth - (series ? 31 : 96)) / growth) : 0;
  const jumped = count > 0 ? entry + count * period : 0;
  const fold = id === "burning";
  const julia = id === "julia";
  if (depth > 1000 && !jumped) throw new RangeError("Unresolved periodic multiplier");
  const [a, b, c, d] = jumped && jumped < cap
    ? cycleDerivative(reference, count, 128).map((v) => fixedToNumber(v, 128 + depth))
    : [];
  const unit = 2 ** -depth;
  return (dx, dy) => {
    if (!dx && !dy) return escaped(cap);
    const u = dx / 2 ** local;
    const v = dy / 2 ** local;
    if (jumped && Math.max(Math.abs(u), Math.abs(v)) > 1024) throw new RangeError("Outside reference window");
    if (jumped >= cap) return escaped(cap);
    const cx = julia ? 0 : u * unit;
    const cy = julia ? 0 : v * unit;
    let x = jumped ? a * u + b * v : julia ? u * unit : 0;
    let y = jumped ? c * u + d * v : julia ? v * unit : 0;
    if (series) [x, y] = series(x, y);
    let m = jumped ? entry : 0;
    let n = jumped;
    while (n < cap) {
      const end = Math.min(cap, n + batch);
      for (; n < end; n++) {
        const rx = orbit[2 * m];
        const ry = orbit[2 * m + 1];
        const zx = rx + x;
        const zy = ry + y;
        if (zx * zx + zy * zy > 4) return escaped(n);
        const nextX = 2 * (rx * x - ry * y) + x * x - y * y + cx;
        const delta = rx * y + ry * x + x * y;
        if (fold) {
          // |XY| − |xy| without cancellation, even when a fold changes sign.
          const base = rx * ry;
          y = 2 * (base + delta < 0
            ? base < 0 ? -delta : -2 * base - delta
            : base < 0 ? 2 * base + delta : delta) + cy;
        } else {
          y = 2 * delta + cy;
        }
        x = nextX;
        if (++m === entry + period) m = entry;
      }
    }
    return escaped(cap);
  };
}

// For c=0 (including the fold) the squared radius squares each step.
// Keep the full product: at 1+iε the entire outward displacement is ε².
function radial(view, { x, y, bits }, cap) {
  const offsetBits = bits + (view.scaleExp ?? 0);
  const shift = BigInt(2 * bits);
  const one = 1n << shift;
  return (dx, dy) => {
    let r2 = (x + fixed(dx, offsetBits)) ** 2n + (y + fixed(dy, offsetBits)) ** 2n;
    if (r2 <= one) return escaped(cap);
    const delta = r2 - one;
    const k = 2 * bits + 1 - delta.toString(2).length;
    if (k > 64) {
      // δ = m·2^-k, 1 ≤ m < 2. At step k, log(r²) = 2^k log(1+δ)
      // differs from m by < 2^(1-k). Only k or k+1 can be the first
      // escape. Stay in fixed point if rounding could change the choice.
      const m = fixedToNumber(delta, 2 * bits - k);
      if (Math.abs(m - Math.LN2 * 2) > 4 * Number.EPSILON) {
        return escaped(Math.min(cap, m > Math.LN2 * 2 ? k : k + 1));
      }
    }
    for (let n = 0; n < cap; n++) {
      if (r2 > 4n * one) return escaped(n);
      r2 = (r2 * r2) >> shift;
    }
    return escaped(cap);
  };
}

// A pin names an exact binary rational, not a nearby algebraic point.
// Bound a disk around its local orbit: if all pixels are guaranteed to
// escape together, the worker can reuse that result across the plate.
function localEscape(id, view, point, cap, batch) {
  const { x, y, bits } = point;
  const shift = BigInt(bits);
  const parameter = id === "mandelbrot" || (id === "burning" && !("cx" in view || "cy" in view));
  const radius = 2n << shift;
  const offsetBits = bits + (view.scaleExp ?? 0);
  const span = 2n * fixed(view.scale, offsetBits);
  const cx = parameter ? x : fixed(view.cx ?? 0, bits);
  const cy = parameter ? y : fixed(view.cy ?? 0, bits);

  function iterate(dx, dy, bound) {
    const real = parameter ? cx + dx : cx;
    const imag = parameter ? cy + dy : cy;
    if (id === "mandelbrot") {
      // The real interval [-2, 1/4] and disks of radius 1/4 about
      // zero and -1 are bounded. Test the whole disk before walking it.
      const unit = 1n << shift;
      const quarter = unit >> 2n;
      if (!bound && !imag && real >= -radius && real <= quarter) return cap;
      if (abs(imag) + bound + (real < -unit / 2n ? abs(real + unit) : abs(real)) <= quarter) return cap;
    }
    let zx = parameter ? 0n : x + dx;
    let zy = parameter ? 0n : y + dy;
    let error = parameter ? 0n : bound;
    let n = 0;
    while (n < cap) {
      const end = Math.min(cap, n + batch);
      for (; n < end; n++) {
        const xx = zx * zx;
        const yy = zy * zy;
        if (bound) {
          if (xx + yy > (radius + error) ** 2n) return n;
          if (error >= radius || xx + yy > (radius - error) ** 2n) return null;
          error = ((error * (2n * (abs(zx) + abs(zy)) + error)) >> shift)
            + (parameter ? bound : 0n) + 3n;
        } else if (xx + yy > radius * radius) return n;
        const xy = zx * zy;
        zx = ((xx - yy) >> shift) + real;
        zy = ((2n * (id === "burning" ? abs(xy) : xy)) >> shift) + imag;
      }
    }
    return cap;
  }
  const uniform = iterate(0n, 0n, span);
  return (dx, dy) => {
    if (uniform !== null && Math.hypot(dx, dy) <= 2 * view.scale) return escaped(uniform);
    return escaped(iterate(fixed(dx, offsetBits), fixed(dy, offsetBits), 0n));
  };
}

const roots = [[1, 0], [-0.5, Math.sqrt(3) / 2], [-0.5, -Math.sqrt(3) / 2]];

function nearest(x, y, limit = Infinity) {
  let basin = -1;
  for (const [i, [rx, ry]] of roots.entries()) {
    const distance = (x - rx) ** 2 + (y - ry) ** 2;
    if (distance < limit) {
      basin = i;
      limit = distance;
    }
  }
  return basin;
}

// N(z) = (2z³+1)/(3z²+p). At a pole the denominator can be smaller
// than a double even *before* squaring. Form the quotient as an integer
// ratio, then skip the far-field contraction N(z) ≈ 2z/3 while |z| > 2^48.
function newton(view, point, cap, pole) {
  const { bits } = point;
  const offsetBits = bits + (view.scaleExp ?? 0);
  const px = fixed(view.px ?? 0, bits);
  const py = fixed(view.py ?? 0, bits);
  const shift = BigInt(bits);
  const one = 1n << (3n * shift);
  const contraction = Math.log2(1.5);
  return (dx, dy) => {
    let x = point.x + fixed(dx, offsetBits);
    let y = point.y + fixed(dy, offsetBits);
    for (let n = 1; n <= cap; n++) {
      if (!px && !py) {
        const basin = nearest(fixedToNumber(x, bits), fixedToNumber(y, bits), 1e-6);
        if (basin >= 0) return { iteration: n, basin };
      }
      const xx = x * x - y * y;
      const yy = 2n * x * y;
      const a = 3n * xx + (px << shift);
      const b = 3n * yy + (py << shift);
      const den = a * a + b * b;
      if (!den || (pole && !dx && !dy)) {
        return { iteration: n, basin: nearest(fixedToNumber(x, bits), fixedToNumber(y, bits)) };
      }
      const real = 2n * (xx * x - yy * y) + one;
      const imag = 2n * (xx * y + yy * x);
      const u = (real * a + imag * b) / den;
      const v = (imag * a - real * b) / den;
      if ((px || py) && (u - x) ** 2n + (v - y) ** 2n < (1n << (2n * shift)) / 1_000_000_000_000n) {
        return { iteration: n, basin: nearest(fixedToNumber(u, bits), fixedToNumber(v, bits)) };
      }
      const exp = (abs(u) + abs(v)).toString(2).length - bits;
      if (exp > 50) {
        const skipped = Math.min(cap - n, Math.floor((exp - 50) / contraction));
        const scale = 2 ** Math.min(51, exp - skipped * contraction);
        const nx = fixedToNumber(u, bits + exp) * scale;
        const ny = fixedToNumber(v, bits + exp) * scale;
        n += skipped;
        if (n === cap) return { iteration: cap, basin: nearest(nx, ny) };
        // The ordinary solver is fast once the pole has separated the pixels.
        // A truncated call is not convergence: resume from this node in fixed point.
        const result = escapeValue("newton", view, nx, ny, cap - n);
        if (result.iteration < 16384 || cap - n <= 16384) return { ...result, iteration: n + result.iteration };
        x = fixed(nx, bits);
        y = fixed(ny, bits);
      } else {
        x = u;
        y = v;
      }
    }
    return { iteration: cap, basin: nearest(fixedToNumber(x, bits), fixedToNumber(y, bits)) };
  };
}

/** Build once per worker job. Offsets use the same mantissa units as view.scale. */
export function extendedSampler(id, view, cap) {
  const exp = view.scaleExp ?? 0;
  const batch = view.batchSize ?? 4096;
  if (!["mandelbrot", "julia", "burning", "newton"].includes(id)) throw new RangeError("Unknown fractal");
  if (!Number.isSafeInteger(cap) || cap < 1 || !Number.isSafeInteger(batch) || batch < 1
    || !Number.isSafeInteger(exp) || !Number.isFinite(view.scale) || view.scale <= 0) {
    throw new RangeError("Invalid precision or iteration request");
  }
  const preset = isPresetTarget(id, view);
  const pureSquare = (id === "julia" || (id === "burning" && ("cx" in view || "cy" in view)))
    && (view.cx ?? 0) === 0 && (view.cy ?? 0) === 0;
  // Direct iteration has to retain the square of a pixel at a critical
  // point, where the first derivative vanishes. The radial path already
  // operates on unshifted products, and periodic orbits use scaled deltas.
  const depth = Math.max(0, Math.ceil(-Math.log2(view.scale) - exp));
  const bits = 192 + (!preset && !pureSquare && id !== "newton" ? 2 * depth : depth);
  // The largest Newton intermediate spans five times the fixed-point width.
  if (bits > (2 ** 30 - 1024) / 6 || exp > 1023) throw new RangeError("Zoom exceeds BigInt capacity");
  const point = preset ? refine(id, view, bits) : {
    bits,
    x: fixed(view.centerX, bits) + fixed(view.centerXLo ?? 0, bits),
    y: fixed(view.centerY, bits) + fixed(view.centerYLo ?? 0, bits),
  };
  const sample = pureSquare ? radial(view, point, cap)
    : id === "newton" ? newton(view, point, cap, preset)
    : preset ? periodic(id, view, point, cap, batch) : localEscape(id, view, point, cap, batch);
  return (dx, dy) => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new RangeError("Invalid pixel offset");
    return sample(dx, dy);
  };
}
