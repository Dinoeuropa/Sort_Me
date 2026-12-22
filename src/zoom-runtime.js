import {
  AUTO_ZOOM_STEP, autoZoomView, coverViews, escapeIterationCap, scaleLog, scaleRatio, zoomPace,
} from "./fractal-view.js";

export const rate = speed => 60 * Math.log2(AUTO_ZOOM_STEP) * zoomPace(speed);
export const travel = (speed, ms) => rate(speed) * ms / 1000;

// Subtract integer parts before conversion. No floating-point absolute clock
// can distinguish successive frames after sufficiently many doublings.
export function position(whole = 0n, fraction = 0) {
  const carry = Math.floor(fraction);
  return { whole: whole + BigInt(carry), fraction: fraction - carry };
}

export const offset = (at, delta) => position(at.whole, at.fraction + delta);
export const distance = (a, b) => Number(a.whole - b.whole) + (a.fraction - b.fraction);

export class ZoomClock {
  constructor(speed, now, at = position()) {
    this.speed = speed;
    this.now = now;
    this.at = at;
    this.paused = false;
  }

  tick(now) {
    // A queued RAF timestamp can precede a more recent input event.
    const elapsed = Math.max(0, now - this.now);
    if (!this.paused) this.at = offset(this.at, travel(this.speed, elapsed));
    this.now += elapsed;
    return this.at;
  }

  change(now, speed, paused) {
    this.tick(now);
    this.speed = speed;
    this.paused = paused;
  }
}

export function viewAt(path, at, ahead = 0) {
  const { whole, fraction } = offset(at, ahead);
  if (whole < 800n) return autoZoomView(path, Number(whole) + fraction);
  // Resolve the center once it has stopped translating. Keep the fractional
  // scale in the mantissa instead of subtracting it from the large exponent.
  const log = Math.log2(path.start.scale) - fraction;
  const exp = BigInt(path.start.scaleExp ?? 0) + BigInt(Math.floor(log)) - whole;
  if (!Number.isSafeInteger(Number(exp))) throw new RangeError("Worker scale exceeds numeric address space");
  return {
    ...autoZoomView(path, 6),
    scale: 2 ** (log - Math.floor(log)),
    scaleExp: Number(exp),
  };
}

export function zoomCap(id, base, octaves) {
  const n = Math.max(0, octaves);
  if (id === "mandelbrot" && n < 32) return escapeIterationCap(id, base, 2 ** n, n);
  // The seahorse multiplier needs ~104 steps per doubling. Switch slope
  // before 96 steps/octave falls behind, without jumping at the crossover.
  const extra = id === "mandelbrot" ? 32 * 96 + (n - 32) * 112 : n * (id === "newton" ? 5 : 96);
  const cap = base + Math.round(extra);
  if (!Number.isSafeInteger(cap)) throw new RangeError("Iteration offset exceeds numeric address space");
  return cap;
}

export function outputSize({width, height, dpr}) {
  const rows = Math.max(1080, Math.round(height * dpr));
  return { width: Math.max(1, Math.round(width * rows / height)), height: rows };
}

/** Each plate has its own interval of usable density, not just a larger viewport.
 * Bound the size of a single allocation; use more jobs for longer forecasts. */
export function planPlate(path, at, dest, speed, latency, still = false) {
  let span = still ? 0 : Math.min(.56, Math.max(.25, travel(speed, latency) * 1.4));
  // A distant target can translate by millions of screen widths in a
  // fraction of an octave. Shorten the job, never the camera's travel.
  for (let i = 0; i < 48; i++, span /= 2) {
    const views = Array.from({ length: 5 }, (_, i) => viewAt(path, at, i * span / 4));
    const last = views.at(-1);
    const view = still ? last : coverViews(views, dest.width / dest.height, 1.08);
    const height = still ? Math.ceil(dest.height * 1.25) : Math.ceil(dest.height * scaleRatio(view, last)) + 1;
    const width = Math.ceil(dest.width * height / dest.height);
    if (height <= Math.ceil(dest.height * 5 / 3) && Math.max(width, height) <= 8192 &&
        width * height <= 4096 ** 2) {
      return { at, span, view, width, height, logScale: scaleLog(last) };
    }
    if (still) break;
  }
  throw new RangeError("Zoom surface exceeds the render budget");
}

/** Rolling local telemetry. Counters include frames that have left the ring. */
export class History {
  constructor(limit = 600) {
    this.frames = [];
    this.limit = limit;
    this.gaps = 0;
    this.soft = 0;
  }

  add(frame) {
    if (frame.gap > 18) this.gaps++;
    if (frame.density < 1) this.soft++;
    if (this.frames.length === this.limit) this.frames.shift();
    this.frames.push(frame);
  }
}

/** Sweep actual parallel batch widths, then stick to the fastest. A large
 * change in delivered throughput invalidates the old comparison. */
export class Parallelism {
  constructor(limit) {
    this.limit = Math.max(1, Math.min(4, limit));
    this.width = 1;
    this.scores = [];
  }

  record(width, elapsed, work = width) {
    if (width !== this.width || !(elapsed > 0)) return;
    const score = work / elapsed;
    const previous = this.scores[width - 1];
    if (previous && (score < previous / 1.5 || score > previous * 1.5)) {
      this.scores = [];
      this.width = 1;
      return;
    }
    this.scores[width - 1] = previous ? .75 * previous + .25 * score : score;
    this.width = this.scores.length < this.limit
      ? this.scores.length + 1
      : this.scores.indexOf(Math.max(...this.scores)) + 1;
  }
}
