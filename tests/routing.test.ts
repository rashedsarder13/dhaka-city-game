import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLS, FLAG, type Chunk } from '../app/src/graph/format';
import { aStar, Graph, haversine } from '../app/src/graph/router';
import { GraphService } from '../app/src/graph/service';
import { congestion, hash01, jamEvent, peak, travelSec } from '../app/src/game/traffic';
import { buildGraph, largestComponent } from '../pipeline/steps/graph';

/**
 *   0 ──arterial── 1 ──arterial── 2
 *   │                            │
 *   └──goli── 3 ──goli── 4 ──goli┘     (goli path is a bit longer)
 *   5 ← oneway from 2 only
 */
function toyGraph(): Graph {
  const P: [number, number][] = [[90.40, 23.75], [90.41, 23.75], [90.42, 23.75], [90.405, 23.746], [90.415, 23.746], [90.43, 23.75]];
  const edge = (id: number, a: number, b: number, cls: number, flags = 0) => {
    const geom = new Float32Array([...P[a], ...P[b]]);
    return { id, a, b, len: haversine(P[a], P[b]), cls, flags, way: 100 + id, nameBn: null, nameEn: `e${id}`, geom };
  };
  const c: Chunk = {
    nodes: P.map(([lon, lat], id) => ({ id, lon, lat })),
    edges: [edge(1, 0, 1, CLS.ARTERIAL), edge(2, 1, 2, CLS.ARTERIAL), edge(3, 0, 3, CLS.GOLI), edge(4, 3, 4, CLS.GOLI), edge(5, 4, 2, CLS.GOLI), edge(6, 2, 5, CLS.STREET, FLAG.ONEWAY)],
  };
  const g = new Graph();
  g.addChunk('0_0', c);
  return g;
}
const base = { vehicle: 'motorbike' as const, startMin: 4 * 60, seed: 1 }; // 4 am: no peak

describe('A* routing', () => {
  it('takes the fast arterial off-peak', () => {
    const r = aStar(toyGraph(), 0, 2, base)!;
    expect(r.nodes).toEqual([0, 1, 2]);
    expect(r.steps.map((s) => s.edge)).toEqual([1, 2]);
    expect(r.coords.length).toBe(3);
  });
  it('switches to golis when main roads are penalised or avoided', () => {
    expect(aStar(toyGraph(), 0, 2, { ...base, goliBias: 3 })!.nodes).toEqual([0, 3, 4, 2]);
    expect(aStar(toyGraph(), 0, 2, { ...base, avoid: [2] })!.nodes).toEqual([0, 3, 4, 2]);
  });
  it('respects oneway', () => {
    expect(aStar(toyGraph(), 2, 5, base)).not.toBeNull();
    expect(aStar(toyGraph(), 5, 2, base)).toBeNull();
  });
  it('keeps bike-only paths for bicycles', () => {
    const g = toyGraph();
    g.edges.get(4)!.flags |= FLAG.BIKE_ONLY;
    expect(aStar(g, 0, 4, { ...base, vehicle: 'motorbike' })!.nodes).toEqual([0, 1, 2, 4]);
    expect(aStar(g, 0, 4, { ...base, vehicle: 'bicycle' })!.nodes).toEqual([0, 3, 4]);
  });
  it('reports honest ETAs (no bias in the returned time)', () => {
    const r1 = aStar(toyGraph(), 0, 2, { ...base, goliBias: 3 })!;
    const sum = r1.steps.reduce((a, s) => a + s.sec, 0);
    expect(r1.sec).toBeCloseTo(sum, 6);
  });
});

describe('traffic model', () => {
  const e = { id: 42, len: 1000, cls: CLS.ARTERIAL, flags: 0 };
  it('is deterministic', () => {
    expect(congestion(e, 540, 7, 'cng')).toBe(congestion(e, 540, 7, 'cng'));
    expect(hash01(1, 2, 3)).toBe(hash01(1, 2, 3));
    expect(hash01(1, 2, 3)).not.toBe(hash01(1, 2, 4));
  });
  it('has rush hours', () => {
    expect(peak(9 * 60)).toBeGreaterThan(0.9);
    expect(peak(18 * 60 + 30)).toBeGreaterThan(0.9);
    expect(peak(3 * 60)).toBeLessThan(0.2);
  });
  it('jams arterials more than golis, CNGs more than bicycles', () => {
    let art = 0, goli = 0, bike = 0, cng = 0;
    for (let id = 0; id < 500; id++) {
      art += congestion({ ...e, id }, 540, 1, 'cng');
      goli += congestion({ ...e, id, cls: CLS.GOLI }, 540, 1, 'cng');
      bike += congestion({ ...e, id }, 540, 1, 'bicycle');
      cng += congestion({ ...e, id }, 540, 1, 'cng');
    }
    expect(art).toBeGreaterThan(goli * 1.5);
    expect(cng).toBeGreaterThan(bike);
  });
  it('jam events only on arterial/main roads and are rarer off-peak', () => {
    let peakJ = 0, night = 0;
    for (let id = 0; id < 5000; id++) { if (jamEvent(id, CLS.ARTERIAL, 540, 3)) peakJ++; if (jamEvent(id, CLS.ARTERIAL, 180, 3)) night++; }
    expect(peakJ).toBeGreaterThan(night);
    expect(jamEvent(1, CLS.GOLI, 540, 3)).toBe(0);
  });
  it('blocks bike-only ways for motor vehicles', () => {
    expect(travelSec({ ...e, flags: FLAG.BIKE_ONLY, cls: CLS.GOLI }, 0, 1, 'cng')).toBe(Infinity);
    expect(isFinite(travelSec({ ...e, flags: FLAG.BIKE_ONLY, cls: CLS.GOLI }, 0, 1, 'bicycle'))).toBe(true);
  });
  it('rain slows flood-prone roads most', () => {
    const dry = congestion(e, 300, 1, 'cng', 0), wet = congestion(e, 300, 1, 'cng', 1), flood = congestion({ ...e, flags: FLAG.FLOOD }, 300, 1, 'cng', 1);
    expect(wet).toBeGreaterThan(dry);
    expect(flood).toBeGreaterThan(wet);
  });
});

describe('graph build (pipeline)', () => {
  const road = (id: number, refs: number[], cls = 'street', oneway = 0) => ({ properties: { id, refs, cls, hw: 'residential', oneway }, geometry: { coordinates: refs.map((r) => [90.4 + r * 0.001, 23.75] as [number, number]) } });
  it('splits ways at shared nodes only and drops islands', () => {
    const g = buildGraph([road(1, [1, 2, 3, 4]), road(2, [3, 10]), road(3, [50, 51])]);
    expect(g.edges.length).toBe(4); // 1-3, 3-4, 3-10, 50-51
    expect(g.edges.find((e) => e.geom.length === 3)).toBeTruthy(); // node 2 stays as interior geometry
    const { graph, keptNodes } = largestComponent(g);
    expect(keptNodes).toBe(4);
    expect(graph.edges.length).toBe(3);
  });
  it('reverses oneway=-1 ways', () => {
    const g = buildGraph([road(1, [1, 2], 'street', -1)]);
    expect(g.nodes[g.edges[0].a].lon).toBeGreaterThan(g.nodes[g.edges[0].b].lon);
  });
});

const DATA = join(__dirname, '..', 'app', 'public', 'data');
describe.skipIf(!existsSync(join(DATA, 'graph', 'index.json')))('real Dhaka graph', () => {
  const svc = new GraphService(DATA + '/', async (u) => { const b = readFileSync(u); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
  it('routes Karwan Bazar → Dhanmondi 27 on real streets', async () => {
    await svc.init();
    const r = await svc.route([90.3935, 23.7515], [90.3755, 23.7555], { vehicle: 'motorbike', startMin: 600, seed: 1 });
    expect(r).not.toBeNull();
    expect(r!.lenM).toBeGreaterThan(1800);   // straight line ≈ 1.9 km
    expect(r!.lenM).toBeLessThan(5000);
    expect(r!.steps.length).toBeGreaterThan(3);
  });
});
