import { escapeSourceBlit, plateFrame, scaleLog, scaleRatio } from "./fractal-view.js";
import { ZoomClock, History, distance, offset, planPlate, travel, viewAt, zoomCap } from "./zoom-runtime.js";
import { ZoomPool } from "./zoom-pool.js";

function release(plate) {
  if (!plate) return;
  // The compositor owns these offscreen canvases, never the page canvas.
  plate.canvas.width = plate.canvas.height = 0;
}

function blit(plate, view, dest) {
  const frame = plateFrame(plate.view, plate.canvas.width, plate.canvas.height);
  return escapeSourceBlit(frame, view, dest.width, dest.height);
}

function draw(ctx, plate, rect) {
  const {sx, sy, sw, sh, dx, dy, dw, dh} = rect;
  ctx.drawImage(plate.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
}

// Only sweep through contiguous completed rows. Blend the moving edge into
// the previous image: adjacent views can differ in palette and sharpness.
function drawProgress(ctx, plate, rect) {
  const {sx, sy, sw, sh, dx, dy, dw, dh} = rect;
  const scale = dh / sh;
  const end = (plate.rows - sy) * scale;
  const band = (a, b) => {
    const bottom = Math.min(b, dh);
    if (bottom <= a) return;
    ctx.drawImage(plate.canvas, sx, sy + a / scale, sw, (bottom - a) / scale,
      dx, dy + a, dw, bottom - a);
  };
  const start = Math.max(0, end - 96);
  band(0, start);
  const step = (end - start) / 16;
  for (let i = 0; i < 16 && start + step * i < dh; i++) {
    ctx.globalAlpha = (15.5 - i) / 16;
    band(start + step * i, start + step * (i + 1));
  }
  ctx.globalAlpha = 1;
}

/** One camera, a complete base image, two future views and one transparent
 * work surface. A tile is drawn in its job's coordinates, never the camera's. */
export class ZoomPlayer {
  constructor({canvas, initial, path, home, base, now, speed, at, render, fail,
    pool = new ZoomPool(), makeCanvas = () => document.createElement("canvas")}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.current = { ...initial, born: now };
    this.view = initial.view;
    this.path = path;
    this.home = home;
    this.base = base;
    this.pool = pool;
    this.render = render;
    this.fail = fail;
    this.makeCanvas = makeCanvas;
    this.clock = new ZoomClock(speed, now, at);
    this.displayed = this.clock.at;
    this.history = new History();
    this.last = now;
    this.latency = 400;
    this.future = [];
  }

  invalidate() {
    this.pool.cancel();
    release(this.pending);
    this.pending = null;
    this.future.forEach(release);
    this.future = [];
    this.refined = false;
    this.replan = true;
  }

  dispose() {
    this.invalidate();
    release(this.current);
    this.disposed = true;
  }

  pause(now) {
    this.clock.change(now, this.clock.speed, true);
    this.retrying = false;
    this.invalidate();
  }

  resume(now) {
    this.invalidate();
    this.retrying = Boolean(this.failed);
    this.failed = false;
    this.last = now;
    this.clock.change(now, this.clock.speed, this.retrying);
  }

  stop(error) {
    this.invalidate();
    this.failed = true;
    this.clock.paused = true;
    this.clock.at = this.displayed;
    this.fail(error);
  }

  request(now, dest) {
    const still = this.clock.paused && !this.retrying;
    if (this.pending || this.future.length >= 2 || (still && this.refined)) return;
    const lead = travel(this.clock.speed, this.latency);
    // If the snapshot runs out before an early opening plate is due, use
    // the measured lead to bridge the gap instead of queuing behind it.
    const opening = this.future[0];
    if (!this.current.at && opening && distance(opening.at, this.clock.at) > lead &&
        !blit(this.current, viewAt(this.path, opening.at), dest)) {
      release(this.future.pop());
    }
    const tail = this.future.at(-1) ?? this.current;
    let at = tail.at ? offset(tail.at, tail.span) : this.clock.at;
    if (still || this.replan) at = this.clock.at;
    else if (!tail.at) {
      const headroom = Math.log2(Math.min(tail.canvas.height / dest.height, tail.canvas.width / dest.width));
      const ahead = Math.max(0, Math.min(headroom, 2 * lead));
      // Extra pixels buy time for a centered zoom, not for a pan off the snapshot.
      const crop = blit(tail, viewAt(this.path, at, Math.max(ahead, lead)), dest);
      const covered = crop && crop.dw >= dest.width - .01 && crop.dh >= dest.height - .01;
      at = offset(at, covered ? ahead : lead);
    } else if (distance(at, this.clock.at) < 0 ||
        (distance(at, this.clock.at) < lead && !blit(tail, viewAt(this.path, this.clock.at, lead), dest))) {
      // Skip obsolete work, not elapsed camera time. A slow worker should
      // render where the camera will be when it finishes.
      at = offset(this.clock.at, lead);
    }
    this.replan = false;
    const plan = planPlate(this.path, at, dest, this.clock.speed, this.latency, still);
    const job = this.render(plan.view);
    const cap = Math.max(zoomCap(job.fractalId, this.base, scaleLog(this.home) - plan.logScale),
      still ? this.current.cap : 0);
    const canvas = this.makeCanvas();
    canvas.width = plan.width;
    canvas.height = plan.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || ctx.isContextLost?.()) throw new Error("Unable to allocate zoom surface");
    const plate = this.pending = { ...plan, canvas, cap, rows: 0, born: now };
    const bands = new Map();
    const receive = (tile, data) => {
      try {
        if (this.pending !== plate) return;
        if (data.bitmap) ctx.drawImage(data.bitmap, tile.x, tile.y);
        else ctx.putImageData(new ImageData(data.pixels, tile.width, tile.height), tile.x, tile.y);
        if (ctx.isContextLost?.()) throw new Error("Zoom surface lost");
        const width = (bands.get(tile.y)?.width ?? 0) + tile.width;
        bands.set(tile.y, {width, height:tile.height});
        while (bands.get(plate.rows)?.width === plate.width) {
          const row = plate.rows;
          plate.rows += bands.get(row).height;
          bands.delete(row);
        }
        plate.backend = data.backend;
      } finally {
        data.bitmap?.close();
      }
    };
    this.pool.run({ ...job, cap, width: plan.width, height: plan.height }, receive, finished => {
      if (this.pending !== plate) return;
      this.pending = null;
      this.latency = Math.max(1, finished - now);
      this.future.push(plate);
      if (still) this.refined = true;
    }, error => {
      if (this.pending === plate) this.stop(error);
    });
  }

  record(now, dest, density, at) {
    this.history.add({
      gap: now - this.last, age: now - this.current.born, density,
      width: dest.width, height: dest.height, ready: this.future.length,
      speed: this.clock.speed, travel: distance(at, this.displayed),
      backend: this.current.backend ?? "snapshot", workers: this.pool.capacity?.width ?? 0,
    });
    this.last = now;
  }

  frame(now, dest) {
    if (this.disposed || this.failed) return this.view;
    try {
      if (this.dest && (dest.width !== this.dest.width || dest.height !== this.dest.height)) this.invalidate();
      this.dest = dest;
      // A retry needs a moving plate at the held depth. Start its clock
      // only when we can actually display that plate, even after visibility changes.
      if (this.retrying) {
        this.clock.paused = true;
        this.clock.at = this.displayed;
        if (this.future.length) {
          this.retrying = false;
          this.clock.change(now, this.clock.speed, false);
        }
      }
      const at = this.clock.tick(now);
      const view = viewAt(this.path, at);
      while (this.future.length && distance(at, this.future[0].at) >= -1e-10) {
        const next = this.future.shift();
        if (!blit(next, view, dest)) {
          release(next);
          continue;
        }
        release(this.current);
        this.current = next;
      }
      this.request(now, dest);
      if (this.failed) return this.view;
      const rect = blit(this.current, view, dest);
      if (!rect || rect.sw <= 1 || rect.sh <= 1) {
        // Distinguish a translated crop from exhausted source resolution.
        // Never advance the displayed depth while waiting for a new image.
        const rows = this.current.canvas.height * scaleRatio(view, this.current.view);
        if (!(rows > 1 && rows * dest.width / dest.height > 1)) throw new Error("No valid source for this view");
        this.record(now, dest, 0, this.displayed);
        return this.view;
      }
      const ctx = this.ctx;
      if (this.canvas.width !== dest.width) this.canvas.width = dest.width;
      if (this.canvas.height !== dest.height) this.canvas.height = dest.height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "low";
      const clipped = rect.dw < dest.width - .01 || rect.dh < dest.height - .01;
      // A wider viewport can expose strips outside the old plate. Backfill
      // them without distorting the valid crop or counting invented detail.
      if (clipped) draw(ctx, this.current, {...rect, dx: 0, dy: 0, dw: dest.width, dh: dest.height});
      draw(ctx, this.current, rect);
      let density = clipped ? 0 : Math.min(rect.sw / dest.width, rect.sh / dest.height);
      if (this.pending?.rows && distance(at, this.pending.at) >= 0) {
        const partial = blit(this.pending, view, dest);
        if (partial && partial.sy < this.pending.rows) {
          drawProgress(ctx, this.pending, partial);
          density = Math.min(density, partial.sw / partial.dw, partial.sh / partial.dh);
        }
      }
      if (ctx.isContextLost?.()) throw new Error("Display surface lost");
      this.record(now, dest, density, at);
      this.displayed = at;
      this.view = view;
    } catch (error) {
      this.stop(error);
    }
    return this.view;
  }
}
