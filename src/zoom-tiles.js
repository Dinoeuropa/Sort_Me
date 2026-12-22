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
  const { floor, top } = paletteWindow(probes, cap);
  const range = top - floor + Number(top < cap);
  return tile => {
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
}

/** Called only in a worker. A job has one palette even if WebGL fails
 * halfway through it. The standard CPU band stores only 16-bit counts. */
export async function tileRenderer(job, paint) {
  const { fractalId, preset, width, height, cap } = job;
  const depth = gpuDepthMode(preset, height);
  if (!depth || cap > ITERATION_LIMIT || (depth !== "deep" && scaleLog(preset) < -92)
    || (preset.pinned && depth === "deep")) {
    return extendedRenderer(job);
  }
  const probe = openPaletteProbe(fractalId, preset, width, height, cap, 4);
  let fit = null;
  while (probe && !fit) fit = probe.step();
  fit ??= { floor: 0, top: cap };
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
    return { pixels: ordinaryPixels(job, fit, tile), backend: "cpu" };
  };
}
