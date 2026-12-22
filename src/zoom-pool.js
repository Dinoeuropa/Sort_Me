import { Parallelism } from "./zoom-runtime.js";
import { TileCursor } from "./zoom-tiles.js";

/** One bounded batch at a time. No worker gets more work until its prior
 * bitmap has been copied and closed. Workers retain shaders between views. */
export class ZoomPool {
  constructor(cores = navigator.hardwareConcurrency || 2) {
    this.capacity = new Parallelism(Math.max(1, cores - 1));
    this.workers = [];
    this.serial = 0;
    this.rows = 32;
  }

  cancel() {
    this.serial++;
    for (const worker of this.workers) worker.terminate();
    this.workers = [];
  }

  run(job, receive, done, fail) {
    const id = ++this.serial;
    const cursor = new TileCursor(job.width, job.height);
    const abort = error => {
      if (id !== this.serial) return;
      this.cancel();
      fail(error);
    };
    const batch = () => {
      if (id !== this.serial) return;
      const start = performance.now();
      const tiles = [];
      for (let i = 0; i < this.capacity.width; i++) {
        const tile = cursor.next(this.rows, 4096);
        if (!tile) break;
        tiles.push(tile);
      }
      if (!tiles.length) return done(start);
      let pending = tiles.length;
      let area = 0;
      for (const [index, tile] of tiles.entries()) {
        area += tile.width * tile.height;
        const worker = this.workers[index] ??= new Worker(
          new URL("./zoom-tile-worker.js", import.meta.url), { type: "module" },
        );
        worker.onerror = worker.onmessageerror = abort;
        worker.onmessage = ({data}) => {
          if (this.serial !== id || data.id !== id) {
            data.bitmap?.close();
            return;
          }
          try {
            if (data.error) throw new Error(data.error);
            receive(tile, data);
            if (--pending) return;
            const elapsed = Math.max(.1, performance.now() - start);
            this.capacity.record(tiles.length, elapsed, area);
            // Include transfer and composition time, not only shader time.
            if (elapsed > 16) this.rows = Math.max(1, this.rows >> 1);
            else if (elapsed < 8) this.rows = Math.min(256, this.rows + 12);
            batch();
          } catch (error) {
            abort(error);
          }
        };
        worker.postMessage({ id, job, tile });
      }
    };
    try {
      batch();
    } catch (error) {
      abort(error);
    }
  }
}
