// Worker-local fixed-point arithmetic. In particular, never convert the *sum*
// of the camera words or an exponent-scaled offset to Number.
export function fixed(value, bits) {
  if (!Number.isFinite(value)) throw new RangeError("Non-finite coordinate");
  if (!value) return 0n;
  const exponent = Math.min(1023, Math.floor(Math.log2(Math.abs(value))));
  // log2 may round *up* to an integer for the double just below a power.
  const significand = BigInt(value / 2 ** exponent * 2 ** 53);
  const shift = BigInt(bits + exponent - 53);
  const result = significand << shift;
  if (shift < 0n && (result >> shift) !== significand) {
    throw new RangeError("Coordinate below working precision");
  }
  return result;
}

const abs = (n) => n < 0n ? -n : n;
const identity = (unit) => [unit, 0n, 0n, unit];
const add = (a, b) => a.map((v, i) => v + b[i]);

// A real 2x2 Jacobian works for both complex squaring and a reflected fold.
function product([a, b, c, d], [e, f, g, h], shift) {
  return [
    (a * e + b * g) >> shift, (a * f + b * h) >> shift,
    (c * e + d * g) >> shift, (c * f + d * h) >> shift,
  ];
}

function equation(id, preset, x, y, bits) {
  const shift = BigInt(bits);
  const unit = 1n << shift;
  if (id === "newton") {
    return {
      fx: (3n * (x * x - y * y) >> shift) + fixed(preset.px ?? 0, bits),
      fy: (6n * x * y >> shift) + fixed(preset.py ?? 0, bits),
      jacobian: [6n * x, -6n * y, 6n * y, 6n * x],
    };
  }
  // z(entry + period) = z(entry). Julia perturbs the initial value;
  // the other two perturb the parameter in every step.
  const julia = id === "julia";
  const fold = id === "burning";
  const entry = julia ? 0 : fold ? 26 : 63;
  const period = fold ? 5 : 1;
  const cx = julia ? fixed(preset.cx ?? 0, bits) : x;
  const cy = julia ? fixed(preset.cy ?? 0, bits) : y;
  let zx = julia ? x : 0n;
  let zy = julia ? y : 0n;
  let derivative = identity(julia ? unit : 0n);
  let cycle = identity(unit);
  let offset = identity(0n);
  let start;
  const orbit = [];
  for (let n = 0; n < entry + period; n++) {
    orbit.push(zx, zy);
    if (n === entry) start = derivative;
    const sign = fold && (zx < 0n) !== (zy < 0n) ? -1n : 1n;
    const local = [2n * zx, -2n * zy, 2n * sign * zy, 2n * sign * zx];
    derivative = product(local, derivative, shift);
    if (!julia) derivative = add(derivative, identity(unit));
    if (n >= entry) {
      cycle = product(local, cycle, shift);
      if (!julia) offset = add(product(local, offset, shift), identity(unit));
    }
    [zx, zy] = [((zx * zx - zy * zy) >> shift) + cx, ((2n * sign * zx * zy) >> shift) + cy];
  }
  return {
    fx: zx - orbit[2 * entry], fy: zy - orbit[2 * entry + 1],
    jacobian: derivative.map((v, i) => v - start[i]),
    entry, period, start, cycle, offset, orbit,
  };
}

// Only retain the last checked reference per worker. Grow in stages from
// the published seed, refining the defining equation, never padding its digits.
let cached;
export function refine(id, preset, required) {
  const key = [id, preset.cx, preset.cy, preset.px, preset.py].join(":");
  const previous = cached?.key === key ? cached : null;
  if (previous && previous.bits >= required) return previous;
  let bits = previous?.bits ?? 192;
  let x = previous?.x ?? fixed(preset.centerX, bits) + fixed(preset.centerXLo ?? 0, bits);
  let y = previous?.y ?? fixed(preset.centerY, bits) + fixed(preset.centerYLo ?? 0, bits);
  while (true) {
    // Allow extra low-bit noise from rounding along the critical orbit.
    let state = equation(id, preset, x, y, bits);
    for (let i = 0; abs(state.fx) + abs(state.fy) > 1n << 40n; i++) {
      const { fx, fy, jacobian: [a, b, c, d] } = state;
      const determinant = a * d - b * c;
      if (!determinant || i >= 5) throw new RangeError("Could not refine zoom target");
      x -= ((fx * d - fy * b) << BigInt(bits)) / determinant;
      y -= ((fy * a - fx * c) << BigInt(bits)) / determinant;
      state = equation(id, preset, x, y, bits);
    }
    if (bits >= required) {
      cached = { key, x, y, bits, ...state };
      return cached;
    }
    const next = Math.min(bits * 2, required + 128);
    x <<= BigInt(next - bits);
    y <<= BigInt(next - bits);
    bits = next;
  }
}

// Compose the affine map D → A D + B by binary powering. A and B may
// grow to thousands of digits; only the selected power is converted to
// floating point, after cancellation with the exponent of the pixel scale.
export function cycleDerivative(reference, count, bits) {
  const narrow = (matrix) => matrix.map((v) => v >> BigInt(reference.bits - bits));
  let a = narrow(reference.cycle);
  let b = narrow(reference.offset);
  let d = narrow(reference.start);
  const shift = BigInt(bits);
  while (count > 0) {
    if (count % 2) d = add(product(a, d, shift), b);
    count = Math.floor(count / 2);
    if (count) {
      b = add(product(a, b, shift), b);
      a = product(a, a, shift);
    }
  }
  return d;
}
