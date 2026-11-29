/** Loads graph chunks on demand and answers routing queries. Runs in the worker (or main thread as fallback). */
import { decodeChunk, type GraphIndex } from './format';
import { aStar, Graph, type Route, type RouteOpts } from './router';
import { fetchBin } from '../fetchbin';

export class GraphService {
  g = new Graph();
  private idx!: GraphIndex;
  private files = new Map<string, string>();
  private pending = new Map<string, Promise<void>>();
  constructor(private base: string, private fetchFn: (url: string) => Promise<ArrayBuffer> = fetchBin) {}

  async init() {
    const txt = new TextDecoder().decode(await this.fetchFn(`${this.base}graph/index.json`));
    this.idx = JSON.parse(txt);
    for (const c of this.idx.chunks) this.files.set(c.cell, c.file);
  }

  private loadCell(cell: string): Promise<void> {
    if (this.g.loadedCells.has(cell) || !this.files.has(cell)) return Promise.resolve();
    let p = this.pending.get(cell);
    if (!p) {
      p = this.fetchFn(`${this.base}graph/${this.files.get(cell)}`).then((buf) => this.g.addChunk(cell, decodeChunk(buf)));
      this.pending.set(cell, p);
    }
    return p;
  }

  /** Load every chunk overlapping the bbox of the points, grown by `margin` cells. */
  async ensure(points: [number, number][], margin = 1) {
    const { bbox, cell } = this.idx;
    const xs = points.map((p) => Math.floor((p[0] - bbox[0]) / cell)), ys = points.map((p) => Math.floor((p[1] - bbox[1]) / cell));
    const jobs: Promise<void>[] = [];
    for (let x = Math.min(...xs) - margin; x <= Math.max(...xs) + margin; x++)
      for (let y = Math.min(...ys) - margin; y <= Math.max(...ys) + margin; y++) jobs.push(this.loadCell(`${x}_${y}`));
    await Promise.all(jobs);
  }

  async nearest(lon: number, lat: number): Promise<number> {
    await this.ensure([[lon, lat]], 0);
    return this.g.nearestNode(lon, lat);
  }

  async route(from: number | [number, number], to: number | [number, number], opts: RouteOpts): Promise<Route | null> {
    const pf = typeof from === 'number' ? this.posOf(from) : from;
    const pt = typeof to === 'number' ? this.posOf(to) : to;
    for (const margin of [1, 2, 4]) {
      await this.ensure([pf, pt], margin);
      const a = typeof from === 'number' ? from : this.g.nearestNode(...from);
      const b = typeof to === 'number' ? to : this.g.nearestNode(...to);
      const r = aStar(this.g, a, b, opts);
      if (r) return r;
    }
    return null;
  }

  private posOf(node: number): [number, number] {
    const p = this.g.pos.get(node);
    if (!p) throw new Error(`node ${node} not loaded; pass coordinates for the first query`);
    return p;
  }
}
