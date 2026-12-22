import assert from "node:assert/strict";
import test from "node:test";
import { escapeBand, presetById } from "../src/fractals.js";
import { paintEscape } from "../src/palettes.js";
import { TileCursor, tileRenderer } from "../src/zoom-tiles.js";

const job = {
  fractalId: "mandelbrot", preset: presetById("mandelbrot", "classic"),
  width: 53, height: 43, cap: 48, paletteId: "classic",
};

test("changing strip sizes mid-row cannot skip or overwrite any pixel", () => {
  const cursor = new TileCursor(53, 43);
  const tiles = [];
  const counts = new Uint8Array(53 * 43);
  let tile;
  while ((tile = cursor.next(tiles.length % 3 ? 9 : 5, tiles.length % 2 ? 20 : 14))) tiles.push(tile);
  for (const {x,y,width,height} of tiles.reverse()) {
    assert.ok(x + width <= 53 && y + height <= 43);
    for (let j = y; j < y + height; j++) for (let i = x; i < x + width; i++) counts[j*53+i]++;
  }
  assert.ok(counts.every(n => n === 1));
});

test("CPU tiles reconstruct exact flipped and unflipped images after GPU failure", async () => {
  for (const flipY of [true, false]) {
    const preset = {...job.preset, flipY};
    const render = await tileRenderer({...job, preset}, () => { throw new Error("lost context"); });
    const image = new Uint8ClampedArray(53 * 43 * 4);
    const cursor = new TileCursor(53,43);
    const tiles = [];
    let tile;
    while ((tile = cursor.next(11, 23))) tiles.push(tile);
    for (const t of tiles.reverse()) {
      const {pixels} = render(t);
      for (let row = 0; row < t.height; row++) {
        image.set(pixels.subarray(row*t.width*4,(row+1)*t.width*4), ((row+t.y)*53+t.x)*4);
      }
    }
    const band = escapeBand(job.fractalId, preset, 53, 43, 48, 0, 43);
    assert.deepEqual(image, paintEscape("classic",band.iterations,band.basins,53,43,48));
  }
});

test("a lost GPU returns CPU pixels, not an empty transferable", async () => {
  const render = await tileRenderer(job, () => ({
    getContext: () => ({isContextLost: () => true}),
    transferToImageBitmap() { throw Error("invalid GPU"); },
  }));
  const result = render({x:0,y:0,width:53,height:2});
  assert.equal(result.pixels.length, 53*2*4);
  assert.equal(result.pixels[3], 255);
});
