import { paintGpuEscape, useGpuSurface } from "./escape-gpu.js";
import { tileRenderer } from "./zoom-tiles.js";

let id = null;
let render;
let gpu = null;
try {
  const surface = new OffscreenCanvas(1, 1);
  const gl = surface.getContext("webgl2", {
    alpha: false, antialias: false, depth: false, stencil: false,
    powerPreference: "high-performance", failIfMajorPerformanceCaveat: true,
  });
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
  // Software GL competes with the browser compositor on the same CPU.
  if (gl && !/swiftshader|llvmpipe|software rasterizer/i.test(renderer)) {
    useGpuSurface(surface);
    gpu = paintGpuEscape;
  }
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
    let result = render(data.tile);
    if (result.bitmap) {
      try {
        self.postMessage({ id, ...result }, [result.bitmap]);
        return;
      } catch {
        result.bitmap.close();
        render = await tileRenderer(data.job);
        result = render(data.tile);
      }
    }
    self.postMessage({ id, ...result }, [result.pixels.buffer]);
  } catch (error) {
    self.postMessage({ id: data.id, error: error.message || "Tile rendering failed" });
  }
};
