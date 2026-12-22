import { gpuDepthMode, ITERATION_LIMIT, scaleLog } from "./fractal-view.js";
import { escapeBand, openPaletteProbe } from "./fractals.js";
import { colorSample, paintEscape, paletteWindow } from "./palettes.js";

/** Finish a horizontal band at the original height even if the budget
 * changes after the first column. This makes tiles safe to finish out of order. */
export class TileCursor {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.x = this.y = 0;
  }

  next(rows, cols) {
    if (this.y >= this.height) return null;
    if (!this.x) this.rows = Math.min(rows, this.height - this.y);
    const width = Math.min(cols, this.width - this.x);
    const tile = { x: this.x, y: this.y, width, height: this.rows };
    this.x += width;
    if (this.x === this.width) {
      this.x = 0;
      this.y += this.rows;
    }
    return tile;
  }
}

// The moving camera always carries two words, but using the perturbation
// loop unnecessarily costs an order of magnitude on shallow CPU frames.
export function cpuPreset(view, height) {
  const pixel = view.scale / height;
  const unit = Math.max(1, Math.abs(view.centerX), Math.abs(view.centerY)) * Number.EPSILON;
  if (view.scaleExp != null || pixel < 4096 * unit ||
    Math.hypot(view.centerXLo ?? 0, view.centerYLo ?? 0) > pixel / 4096) return view;
  const {centerXLo, centerYLo, ...direct} = view;
  return direct;
}

function ordinaryPixels(job, fit, tile) {
  const { fractalId, preset, width, height, cap, paletteId } = job;
  const { iterations, basins } = escapeBand(fractalId, preset, width, height, cap, tile.y, tile.height);
  const pixels = paintEscape(paletteId, iterations, basins, width, tile.height, cap, tile.height, null, fit.floor, fit.top);
  if (width === tile.width) return pixels;
  const cropped = new Uint8ClampedArray(tile.width * tile.height * 4);
  for (let r = 0; r < tile.height; r++) {
    const start = 4 * (r * width + tile.x);
    cropped.set(pixels.subarray(start, start + tile.width * 4), r * tile.width * 4);
  }
  return cropped;
}

// Do not allocate a color table proportional to an arbitrarily deep cap.
async function extendedRenderer({fractalId, preset, width, height, cap, paletteId}) {
  const { extendedSampler } = await import("./extended-escape.js");
  const sample = extendedSampler(fractalId, preset, cap);
  const at = (x, y) => sample(
    (x - width / 2) / height * preset.scale,
    (y - height / 2) / height * preset.scale * (preset.flipY ? 1 : -1),
  );
  const probes = [];
  for (let i = 0; i < 16; i++) {
    probes.push(at((i % 4 + .5) * width / 4, (Math.floor(i / 4) + .5) * height / 4).iteration);
  }
  // A uniform grid misses the longest-lived samples near the focus.
  // Include adjacent pixels so the palette doesn't clip the entire center.
  for (const dx of [-.5,.5]) for (const dy of [-.5,.5]) {
    probes.push(at(width / 2 + dx, height / 2 + dy).iteration);
  }
  const { floor, top } = paletteWindow(probes, cap);
  const range = top - floor + Number(top < cap);
  const render = tile => {
    const pixels = new Uint8ClampedArray(tile.width * tile.height * 4);
    let index = 0;
    for (let y = 0; y < tile.height; y++) {
      for (let x = 0; x < tile.width; x++) {
        const { iteration, basin } = at(x + tile.x + .5, y + tile.y + .5);
        const rgb = colorSample(paletteId, Math.max(0, iteration - floor), range, basin);
        pixels.set(rgb, index);
        pixels[index + 3] = 255;
        index += 4;
      }
    }
    return { pixels, backend: "extended" };
  };
  return {render, fit:{floor, top}};
}

/** Called only in a worker. A job has one palette even if WebGL fails
 * halfway through it. The standard CPU band stores only 16-bit counts. */
export async function tileRenderer(job, paint) {
  const { fractalId, preset, width, height, cap } = job;
  const depth = gpuDepthMode(preset, height);
  const log = scaleLog(preset);
  // The deep shader starts exactly at the seahorse, even for nearby pins.
  const gpuEligible = depth && cap <= ITERATION_LIMIT && (depth === "deep" || log >= -92)
    && !(preset.pinned && (depth === "deep" || log < -48));
  // Tiny CPU crops should not walk every column of each intersecting row.
  // Share the focal probes with WebGL so a lost context can't change colors.
  const seahorse = fractalId === "mandelbrot" && !preset.pinned && log < -26;
  const extended = !gpuEligible || seahorse ? await extendedRenderer(job) : null;
  if (!gpuEligible || (extended && !paint)) return extended.render;
  const cpu = {...job, preset: cpuPreset(preset, height)};
  let fit = extended?.fit;
  if (!fit) {
    const probe = openPaletteProbe(fractalId, cpu.preset, width, height, cap, 4);
    while (probe && !fit) fit = probe.step();
    fit ??= { floor: 0, top: cap };
  }
  return tile => {
    if (paint) {
      try {
        const sheet = paint({
          ...job, depth, ...fit,
          rows: { from: tile.y, to: tile.y + tile.height },
          cols: { from: tile.x, to: tile.x + tile.width },
        });
        const gl = sheet?.getContext("webgl2");
        if (gl && !gl.isContextLost() && gl.getError() === gl.NO_ERROR) {
          return { bitmap: sheet.transferToImageBitmap(), backend: "gpu" };
        }
      } catch {
        // The same tile is still outstanding. Recompute it in this worker.
      }
      paint = null;
    }
    if (extended) return extended.render(tile);
    return { pixels: ordinaryPixels(cpu, fit, tile), backend: "cpu" };
  };
}
