/**
 * Main-thread facade for routing. Prefers a Web Worker; if workers are not
 * available (or blocked by the host), falls back to running on the main thread.
 */
import RouterWorker from './worker?worker&inline';
import type { Route, RouteOpts } from './router';
import { GraphService } from './service';

type Pending = { res: (v: any) => void; rej: (e: Error) => void };

export class RouterClient {
  private w: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private local: GraphService | null = null;
  mode: 'worker' | 'main' = 'worker';

  constructor(private base: string) {}

  async init() {
    try {
      this.w = new RouterWorker();
      this.w.onmessage = (ev) => {
        const p = this.pending.get(ev.data.id);
        if (!p) return;
        this.pending.delete(ev.data.id);
        if (ev.data.ok) p.res(ev.data.result); else p.rej(new Error(ev.data.error));
      };
      await Promise.race([this.call({ type: 'init', base: this.base }), new Promise((_, rej) => setTimeout(() => rej(new Error('worker timeout')), 8000))]);
    } catch (e) {
      console.warn('Routing worker unavailable, using main thread:', e);
      this.w?.terminate();
      this.w = null;
      this.mode = 'main';
      this.local = new GraphService(this.base);
      await this.local.init();
    }
  }

  private call(msg: any): Promise<any> {
    const id = ++this.seq;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej }); this.w!.postMessage({ ...msg, id }); });
  }

  route(from: number | [number, number], to: number | [number, number], opts: RouteOpts): Promise<Route | null> {
    return this.w ? this.call({ type: 'route', from, to, opts }) : this.local!.route(from, to, opts);
  }
  nearest(lon: number, lat: number): Promise<number> {
    return this.w ? this.call({ type: 'nearest', lon, lat }) : this.local!.nearest(lon, lat);
  }
}
