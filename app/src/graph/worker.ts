/// <reference lib="webworker" />
import { GraphService } from './service';

let svc: GraphService | null = null;
let ready: Promise<void> | null = null;

self.onmessage = async (ev: MessageEvent) => {
  const m = ev.data;
  try {
    if (m.type === 'init') {
      svc = new GraphService(m.base);
      ready = svc.init();
      await ready;
      (self as any).postMessage({ id: m.id, ok: true });
      return;
    }
    await ready;
    if (m.type === 'route') (self as any).postMessage({ id: m.id, ok: true, result: await svc!.route(m.from, m.to, m.opts) });
    else if (m.type === 'nearest') (self as any).postMessage({ id: m.id, ok: true, result: await svc!.nearest(m.lon, m.lat) });
  } catch (e) {
    (self as any).postMessage({ id: m.id, ok: false, error: String((e as Error)?.message ?? e) });
  }
};
