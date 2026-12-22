import { paintGpuEscape, useGpuSurface } from "./escape-gpu.js";
import { tileRenderer } from "./zoom-tiles.js";

let id = null;
let render;
let gpu = null;
try {
  useGpuSurface(new OffscreenCanvas(1, 1));
  gpu = paintGpuEscape;
} catch {
  // A worker with no OffscreenCanvas can still return transferable CPU pixels.
}

// The page assigns at most one tile per worker. The next request doubles
// as acknowledgement that the previous transfer has been consumed.
self.onmessage = async ({ data }) => {
  try {
    if (id !== data.id) {
      render = await tileRenderer(data.job, gpu);
      id = data.id;
    }
    const result = render(data.tile);
    const transfer = result.bitmap ?? result.pixels.buffer;
    self.postMessage({ id, ...result }, [transfer]);
  } catch (error) {
    self.postMessage({ id: data.id, error: error.message || "Tile rendering failed" });
  }
};
