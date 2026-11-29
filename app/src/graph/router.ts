/**
 * A* router over a lazily-loaded, chunked graph. Pure logic + an injectable
 * chunk loader, so it runs in a Web Worker, on the main thread, or in tests.
 */
import { type Chunk, type Edge, FLAG, CLS } from './format';
import { travelSec, type Vehicle } from '../game/traffic';

export interface RouteOpts {
  vehicle: Vehicle;
  /** Game clock, minutes since midnight, at departure. */
  startMin: number;
  seed: number;
  rain?: number;
  /** Extra multiplier on main roads (>1 = prefer golis). */
  goliBias?: number;
  /** Edge ids to avoid (time ×20), e.g. a jam the player wants to dodge. */
  avoid?: number[];
}
export interface RouteStep { edge: number; from: number; to: number; len: number; sec: number; cls: number; flags: number; way: number; nameBn: string | null; nameEn: string | null; startM: number; /** index into Route.coords where this step starts */ ci: number }
export interface Route { nodes: number[]; steps: RouteStep[]; coords: [number, number][]; lenM: number; sec: number }

export class Graph {
  pos = new Map<number, [number, number]>();
  edges = new Map<number, Edge>();
  adj = new Map<number, number[]>(); // node → edge ids usable starting at node (direction-aware)
  loadedCells = new Set<string>();

  addChunk(cell: string, c: Chunk) {
    if (this.loadedCells.has(cell)) return;
    this.loadedCells.add(cell);
    for (const n of c.nodes) this.pos.set(n.id, [n.lon, n.lat]);
    for (const e of c.edges) {
      if (this.edges.has(e.id)) continue;
      this.edges.set(e.id, e);
      this.link(e.a, e.id);
      if (!(e.flags & FLAG.ONEWAY)) this.link(e.b, e.id);
    }
  }
  private link(n: number, e: number) {
    const l = this.adj.get(n);
    if (l) l.push(e); else this.adj.set(n, [e]);
  }
  other(e: Edge, n: number) { return e.a === n ? e.b : e.a; }
  /** Geometry of edge e walked starting at node n. */
  geomFrom(e: Edge, n: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i < e.geom.length; i += 2) out.push([e.geom[i], e.geom[i + 1]]);
    return e.a === n ? out : out.reverse();
  }
  nearestNode(lon: number, lat: number): number {
    let best = -1, bd = Infinity;
    const k = Math.cos((lat * Math.PI) / 180);
    for (const [id, [x, y]] of this.pos) {
      if (!this.adj.has(id)) continue;
      const d = ((x - lon) * k) ** 2 + (y - lat) ** 2;
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }
}

const R = 6371000;
export function haversine(a: [number, number], b: [number, number]) {
  const dLat = ((b[1] - a[1]) * Math.PI) / 180, dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Binary min-heap keyed by f. */
class Heap {
  k: number[] = []; v: number[] = [];
  push(key: number, val: number) {
    this.k.push(key); this.v.push(val);
    let i = this.k.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (this.k[p] <= this.k[i]) break; this.swap(i, p); i = p; }
  }
  pop(): number {
    const top = this.v[0], lk = this.k.pop()!, lv = this.v.pop()!;
    if (this.k.length) {
      this.k[0] = lk; this.v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.k.length && this.k[l] < this.k[m]) m = l;
        if (r < this.k.length && this.k[r] < this.k[m]) m = r;
        if (m === i) break;
        this.swap(i, m); i = m;
      }
    }
    return top;
  }
  get size() { return this.k.length; }
  private swap(a: number, b: number) { [this.k[a], this.k[b]] = [this.k[b], this.k[a]]; [this.v[a], this.v[b]] = [this.v[b], this.v[a]]; }
}

/**
 * Time-dependent A*: edge cost uses the clock at the moment the rider reaches it.
 * Heuristic = straight-line distance at the vehicle's top speed (admissible).
 */
export function aStar(g: Graph, from: number, to: number, o: RouteOpts): Route | null {
  if (from === to) return { nodes: [from], steps: [], coords: [g.pos.get(from)!], lenM: 0, sec: 0 };
  const target = g.pos.get(to);
  if (!target || !g.pos.has(from)) return null;
  const vmax = ({ bicycle: 15, motorbike: 34, cng: 30 } as const)[o.vehicle] / 3.6;
  const avoid = new Set(o.avoid ?? []);
  const bias = o.goliBias ?? 1;
  const gScore = new Map<number, number>([[from, 0]]);
  const came = new Map<number, number>(); // node → edge id used to reach it
  const open = new Heap();
  open.push(haversine(g.pos.get(from)!, target) / vmax, from);
  const closed = new Set<number>();
  while (open.size) {
    const n = open.pop();
    if (n === to) break;
    if (closed.has(n)) continue;
    closed.add(n);
    const gn = gScore.get(n)!;
    for (const eid of g.adj.get(n) ?? []) {
      const e = g.edges.get(eid)!;
      const m = g.other(e, n);
      if (closed.has(m) || !g.pos.has(m)) continue;
      let c = travelSec(e, o.startMin + gn / 60, o.seed, o.vehicle, o.rain ?? 0);
      if (!isFinite(c)) continue;
      if (bias !== 1 && e.cls <= CLS.MAIN) c *= bias;
      if (avoid.has(eid)) c *= 20;
      const t = gn + c;
      if (t < (gScore.get(m) ?? Infinity)) {
        gScore.set(m, t);
        came.set(m, eid);
        open.push(t + haversine(g.pos.get(m)!, target) / vmax, m);
      }
    }
  }
  if (!came.has(to)) return null;
  // Rebuild, then re-time without the bias/avoid penalties so ETAs are honest.
  const edgesRev: number[] = [];
  for (let n = to; n !== from;) { const eid = came.get(n)!; edgesRev.push(eid); n = g.other(g.edges.get(eid)!, n); }
  const nodes = [from];
  const steps: RouteStep[] = [];
  const coords: [number, number][] = [g.pos.get(from)!];
  let len = 0, sec = 0, cur = from;
  for (const eid of edgesRev.reverse()) {
    const e = g.edges.get(eid)!;
    const nxt = g.other(e, cur);
    const s = travelSec(e, o.startMin + sec / 60, o.seed, o.vehicle, o.rain ?? 0);
    steps.push({ edge: eid, from: cur, to: nxt, len: e.len, sec: s, cls: e.cls, flags: e.flags, way: e.way, nameBn: e.nameBn, nameEn: e.nameEn, startM: len, ci: coords.length - 1 });
    for (const c of g.geomFrom(e, cur).slice(1)) coords.push(c);
    len += e.len; sec += s; cur = nxt; nodes.push(nxt);
  }
  return { nodes, steps, coords, lenM: len, sec };
}
