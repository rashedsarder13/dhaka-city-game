/**
 * Step: routing graph + game data for the client.
 *   graph/index.json + graph/c{col}_{row}.bin   intersections-only graph, chunked on a grid
 *   places.json     pickups (food) and drop-offs (shops, offices, homes, landmarks), snapped to the graph
 *   wards.json      ward list: census pop, thanas, centroid, neighbours
 *   wards.geojson   simplified ward polygons (fog of war)
 *   thanas.json     thana label points (groupings of wards)
 *   metro.geojson   copy of data/out/metro.geojson
 *
 * Binary chunk layout (little-endian), see app/src/graph/format.ts:
 *   u32 magic 'GOLI', u32 version, u32 nNodes, u32 nEdges, u32 nCoords, u32 namesBytes
 *   nodes:  nNodes × (u32 id, f32 lon, f32 lat)
 *   edges:  nEdges × (u32 a, u32 b, f32 lenM, u8 cls, u8 flags, u16 pad, i32 name, u32 way, u32 c0, u32 cN, u32 edgeId)  = 36 bytes
 *   coords: nCoords × (f32 lon, f32 lat)            interior points of edges
 *   names:  UTF-8 JSON array of [bn|null, en|null]
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as turf from '@turf/turf';
import type { CityConfig } from '../config/dhaka.js';
import { log } from '../lib/log.js';
import { CURATED_DIR, OUT_DIR, WORK_DIR } from '../lib/paths.js';
import { APP_DATA } from './tiles.js';

export const CLS = { arterial: 0, main: 1, street: 2, goli: 3 } as const;
export const FLAG = { ONEWAY: 1, BRIDGE: 2, BIKE_ONLY: 4, FLOOD: 8 } as const;
export const GRAPH_BBOX: [number, number, number, number] = [90.30, 23.64, 90.54, 23.93];
export const CELL = 0.04;
const BIKE_ONLY = new Set(['footway', 'path', 'steps', 'pedestrian', 'cycleway', 'bridleway']);

export interface BuiltGraph {
  nodes: { lon: number; lat: number }[];
  edges: { a: number; b: number; len: number; cls: number; flags: number; name: number; way: number; geom: [number, number][] }[];
  names: [string | null, string | null][];
}

/** Build an intersections-only graph from road features (pure; unit-tested). */
export function buildGraph(roads: { properties: any; geometry: { coordinates: [number, number][] } }[]): BuiltGraph {
  const use = new Map<number, number>();
  for (const r of roads) for (const [i, id] of (r.properties.refs as number[]).entries()) {
    const ends = i === 0 || i === r.properties.refs.length - 1;
    use.set(id, (use.get(id) ?? 0) + (ends ? 2 : 1));
  }
  const nodeIdx = new Map<number, number>();
  const nodes: BuiltGraph['nodes'] = [];
  const names: BuiltGraph['names'] = [];
  const nameIdx = new Map<string, number>();
  const edges: BuiltGraph['edges'] = [];
  const nodeOf = (osmId: number, c: [number, number]) => {
    let i = nodeIdx.get(osmId);
    if (i === undefined) { i = nodes.length; nodeIdx.set(osmId, i); nodes.push({ lon: c[0], lat: c[1] }); }
    return i;
  };
  for (const r of roads) {
    const p = r.properties, refs: number[] = p.refs, cs = r.geometry.coordinates;
    const cls = (CLS as any)[p.cls];
    if (cls === undefined) continue;
    let flags = 0;
    if (p.bridge) flags |= FLAG.BRIDGE;
    if (BIKE_ONLY.has(p.hw)) flags |= FLAG.BIKE_ONLY;
    if (p.flood_prone) flags |= FLAG.FLOOD;
    let name = -1;
    if (p.name_bn || p.name_en) {
      const k = `${p.name_bn ?? ''}|${p.name_en ?? ''}`;
      if (!nameIdx.has(k)) { nameIdx.set(k, names.length); names.push([p.name_bn ?? null, p.name_en ?? null]); }
      name = nameIdx.get(k)!;
    }
    let start = 0;
    for (let i = 1; i < refs.length; i++) {
      if (i < refs.length - 1 && (use.get(refs[i]) ?? 0) < 2) continue;
      const seg = cs.slice(start, i + 1);
      let a = nodeOf(refs[start], cs[start]), b = nodeOf(refs[i], cs[i]);
      let geom = seg;
      let f = flags;
      if (p.oneway === 1) f |= FLAG.ONEWAY;
      else if (p.oneway === -1) { [a, b] = [b, a]; geom = [...seg].reverse(); f |= FLAG.ONEWAY; }
      if (a !== b) {
        let len = 0;
        for (let k = 1; k < geom.length; k++) len += turf.distance(geom[k - 1], geom[k], { units: 'meters' });
        edges.push({ a, b, len, cls, flags: f, name, way: p.id, geom });
      }
      start = i;
    }
  }
  return { nodes, edges, names };
}

/** Keep only the largest weakly-connected component; returns the kept graph. */
export function largestComponent(g: BuiltGraph): { graph: BuiltGraph; keptNodes: number; totalNodes: number } {
  const parent = g.nodes.map((_, i) => i);
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (const e of g.edges) { const ra = find(e.a), rb = find(e.b); if (ra !== rb) parent[ra] = rb; }
  const size = new Map<number, number>();
  g.nodes.forEach((_, i) => size.set(find(i), (size.get(find(i)) ?? 0) + 1));
  const best = [...size.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const remap = new Map<number, number>();
  const nodes: BuiltGraph['nodes'] = [];
  g.nodes.forEach((n, i) => { if (find(i) === best) { remap.set(i, nodes.length); nodes.push(n); } });
  const edges = g.edges.filter((e) => remap.has(e.a)).map((e) => ({ ...e, a: remap.get(e.a)!, b: remap.get(e.b)! }));
  return { graph: { nodes, edges, names: g.names }, keptNodes: nodes.length, totalNodes: g.nodes.length };
}

export const cellOf = (lon: number, lat: number) => `${Math.floor((lon - GRAPH_BBOX[0]) / CELL)}_${Math.floor((lat - GRAPH_BBOX[1]) / CELL)}`;

function encodeChunk(nodeIds: number[], g: BuiltGraph, edgeIds: number[]): Buffer {
  const names: [string | null, string | null][] = [];
  const nameMap = new Map<number, number>();
  const coords: number[] = [];
  const E = Buffer.alloc(edgeIds.length * 36);
  edgeIds.forEach((ei, k) => {
    const e = g.edges[ei];
    let nm = -1;
    if (e.name >= 0) { if (!nameMap.has(e.name)) { nameMap.set(e.name, names.length); names.push(g.names[e.name]); } nm = nameMap.get(e.name)!; }
    const c0 = coords.length / 2;
    for (const c of e.geom.slice(1, -1)) coords.push(c[0], c[1]);
    const o = k * 36;
    E.writeUInt32LE(e.a, o); E.writeUInt32LE(e.b, o + 4); E.writeFloatLE(e.len, o + 8);
    E.writeUInt8(e.cls, o + 12); E.writeUInt8(e.flags, o + 13); E.writeUInt16LE(0, o + 14);
    E.writeInt32LE(nm, o + 16); E.writeUInt32LE(e.way, o + 20); E.writeUInt32LE(c0, o + 24); E.writeUInt32LE(coords.length / 2 - c0, o + 28);
    E.writeUInt32LE(ei, o + 32);
  });
  const N = Buffer.alloc(nodeIds.length * 12);
  nodeIds.forEach((ni, k) => { N.writeUInt32LE(ni, k * 12); N.writeFloatLE(g.nodes[ni].lon, k * 12 + 4); N.writeFloatLE(g.nodes[ni].lat, k * 12 + 8); });
  const C = Buffer.alloc(coords.length * 4);
  coords.forEach((v, i) => C.writeFloatLE(v, i * 4));
  const nameBuf = Buffer.from(JSON.stringify(names), 'utf8');
  const H = Buffer.alloc(24);
  H.write('GOLI', 0, 'ascii'); H.writeUInt32LE(2, 4); H.writeUInt32LE(nodeIds.length, 8); H.writeUInt32LE(edgeIds.length, 12); H.writeUInt32LE(coords.length / 2, 16); H.writeUInt32LE(nameBuf.length, 20);
  return Buffer.concat([H, N, E, C, nameBuf]);
}

export async function graph(_city: CityConfig) {
  const [w, s, e, n] = GRAPH_BBOX;
  const roads = JSON.parse(readFileSync(join(WORK_DIR, 'roads.geojson'), 'utf8')).features
    .filter((f: any) => f.properties.cls !== 'none' && f.properties.access !== 'private' && f.properties.access !== 'no')
    .filter((f: any) => f.geometry.coordinates.some(([x, y]: number[]) => x >= w && x <= e && y >= s && y <= n));
  const raw = buildGraph(roads);
  const { graph: g, keptNodes, totalNodes } = largestComponent(raw);
  log(`graph: ${g.nodes.length} nodes, ${g.edges.length} edges (largest component keeps ${(100 * keptNodes / totalNodes).toFixed(1)} % of ${totalNodes} nodes)`);

  // ---- chunk ----
  const dir = join(APP_DATA, 'graph');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cellNodes = new Map<string, number[]>();
  g.nodes.forEach((nd, i) => { const c = cellOf(nd.lon, nd.lat); if (!cellNodes.has(c)) cellNodes.set(c, []); cellNodes.get(c)!.push(i); });
  const cellEdges = new Map<string, number[]>();
  g.edges.forEach((ed, i) => {
    const ca = cellOf(g.nodes[ed.a].lon, g.nodes[ed.a].lat), cb = cellOf(g.nodes[ed.b].lon, g.nodes[ed.b].lat);
    for (const c of new Set([ca, cb])) { if (!cellEdges.has(c)) cellEdges.set(c, []); cellEdges.get(c)!.push(i); }
  });
  const chunkFiles: { cell: string; file: string; nodes: number; edges: number; bytes: number }[] = [];
  for (const [cell, ns] of cellNodes) {
    // Nodes referenced by this chunk's edges but living elsewhere are included too, so edge geometry is complete.
    const es = cellEdges.get(cell) ?? [];
    const allNodes = new Set(ns);
    for (const ei of es) { allNodes.add(g.edges[ei].a); allNodes.add(g.edges[ei].b); }
    const buf = encodeChunk([...allNodes], g, es);
    const file = `c${cell}.bin`;
    writeFileSync(join(dir, file), buf);
    chunkFiles.push({ cell, file, nodes: ns.length, edges: es.length, bytes: buf.length });
  }
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ version: 2, bbox: GRAPH_BBOX, cell: CELL, nodes: g.nodes.length, edges: g.edges.length, chunks: chunkFiles }));

  // ---- wards ----
  const wards = JSON.parse(readFileSync(join(OUT_DIR, 'wards.geojson'), 'utf8')).features;
  const curated = JSON.parse(readFileSync(join(CURATED_DIR, 'thanas.json'), 'utf8')).thanas;
  const census = JSON.parse(readFileSync(join(OUT_DIR, 'census2022.json'), 'utf8'));
  const thanaById = new Map(curated.map((t: any) => [t.id, t]));
  const censusKeyToThana = new Map<string, string>();
  for (const t of curated) for (const k of t.census) censusKeyToThana.set(k, t.id);
  const wardParts = new Map<string, { thana: string; pop: number }[]>();
  for (const tp of census.thanaParts) for (const wd of tp.wards) {
    const id = `${wd.cc}-${String(wd.ward).padStart(2, '0')}`;
    if (!wardParts.has(id)) wardParts.set(id, []);
    wardParts.get(id)!.push({ thana: censusKeyToThana.get(`${tp.cc}:${tp.name}`)!, pop: wd.pop });
  }
  const simple = wards.map((f: any) => turf.simplify(f, { tolerance: 0.00008, highQuality: true }));
  const bboxes = wards.map((f: any) => turf.bbox(turf.buffer(f, 0.03, { units: 'kilometers' })!));
  const wardOut = wards.map((f: any, i: number) => {
    const p = f.properties;
    const parts = (wardParts.get(p.id) ?? []).sort((a, b) => b.pop - a.pop);
    const neighbours: string[] = [];
    wards.forEach((g2: any, j: number) => {
      if (i === j) return;
      const a = bboxes[i], b = bboxes[j];
      if (a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]) return;
      if (turf.booleanIntersects(turf.buffer(f, 0.03, { units: 'kilometers' }) as any, g2)) neighbours.push(g2.properties.id);
    });
    const c = turf.pointOnFeature(f).geometry.coordinates;
    return {
      id: p.id, cc: p.cc, ward: p.ward, pop: p.censusPop2022, areaKm2: p.areaKm2,
      thanas: parts.map((x) => ({ id: x.thana, pop: x.pop })), mainThana: parts[0]?.thana ?? null,
      c: [+c[0].toFixed(5), +c[1].toFixed(5)], neighbours,
    };
  });
  writeFileSync(join(APP_DATA, 'wards.json'), JSON.stringify(wardOut));
  writeFileSync(join(APP_DATA, 'wards.geojson'), JSON.stringify({ type: 'FeatureCollection', features: simple.map((f: any) => ({ type: 'Feature', geometry: f.geometry, properties: { id: f.properties.id } })) }));

  // ---- thana label points: centroid of the wards where the thana has the largest share ----
  const thanaOut = curated.map((t: any) => {
    const mine = wardOut.filter((wd: any) => wd.mainThana === t.id);
    const any = mine.length ? mine : wardOut.filter((wd: any) => wd.thanas.some((x: any) => x.id === t.id));
    const c = any.length ? [any.reduce((a: number, x: any) => a + x.c[0], 0) / any.length, any.reduce((a: number, x: any) => a + x.c[1], 0) / any.length] : null;
    return { id: t.id, en: t.en, bn: t.bn, c: c && [+c[0].toFixed(5), +c[1].toFixed(5)], wards: wardOut.filter((wd: any) => wd.thanas.some((x: any) => x.id === t.id)).map((wd: any) => wd.id), approx: !mine.length };
  });
  writeFileSync(join(APP_DATA, 'thanas.json'), JSON.stringify(thanaOut));

  // ---- places ----
  // Grid index of graph nodes (only nodes on drivable, non-bike-only edges) for snapping.
  const drivable = new Set<number>();
  for (const ed of g.edges) if (!(ed.flags & FLAG.BIKE_ONLY)) { drivable.add(ed.a); drivable.add(ed.b); }
  const G = 0.002, grid = new Map<string, number[]>();
  for (const i of drivable) { const k = `${Math.floor(g.nodes[i].lon / G)}_${Math.floor(g.nodes[i].lat / G)}`; if (!grid.has(k)) grid.set(k, []); grid.get(k)!.push(i); }
  const snap = (lon: number, lat: number, maxM = 200): number => {
    const gx = Math.floor(lon / G), gy = Math.floor(lat / G);
    let best = -1, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const i of grid.get(`${gx + dx}_${gy + dy}`) ?? []) {
      const d = turf.distance([lon, lat], [g.nodes[i].lon, g.nodes[i].lat], { units: 'meters' });
      if (d < bd) { bd = d; best = i; }
    }
    return bd <= maxM ? best : -1;
  };
  const wardBoxes = wards.map((f: any) => turf.bbox(f));
  const wardAt = (lon: number, lat: number): string | null => {
    for (let i = 0; i < wards.length; i++) {
      const b = wardBoxes[i];
      if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      if (turf.booleanPointInPolygon([lon, lat], wards[i])) return wards[i].properties.id;
    }
    return null;
  };
  type Place = [number, number, string, string, string | null, string | null, number, number]; // lon, lat, kind, ward, bn, en, node, verified(0/1/-1)
  const places: Place[] = [];
  const DROP = new Set(['shop', 'market', 'office', 'school', 'university', 'hospital', 'health', 'hotel', 'government', 'worship', 'stadium', 'park', 'transport']);
  for (const f of JSON.parse(readFileSync(join(WORK_DIR, 'pois.geojson'), 'utf8')).features) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates;
    const kind = p.cat === 'food' ? 'food' : DROP.has(p.cat) ? p.cat : null;
    if (!kind || !(p.name_bn || p.name_en)) continue;
    const ward = wardAt(lon, lat); if (!ward) continue;
    const node = snap(lon, lat); if (node < 0) continue;
    places.push([+lon.toFixed(5), +lat.toFixed(5), kind, ward, p.name_bn, p.name_en, node, -1]);
  }
  for (const f of JSON.parse(readFileSync(join(OUT_DIR, 'landmarks.geojson'), 'utf8')).features) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates;
    const ward = wardAt(lon, lat); if (!ward) continue;
    const node = snap(lon, lat, 400); if (node < 0) continue;
    places.push([+lon.toFixed(5), +lat.toFixed(5), 'landmark', ward, p.bn ?? null, p.en ?? null, node, p.verified ? 1 : 0]);
  }
  // Homes: sample residential street nodes per ward, ~1 per 2,500 residents (min 8, max 60).
  const streetNodes = new Map<string, number[]>();
  const nodeName = new Map<number, number>();
  for (const ed of g.edges) {
    if (ed.cls < 2 || (ed.flags & FLAG.BIKE_ONLY)) continue;
    const nd = g.nodes[ed.a];
    const ward = null as string | null;
    void ward;
    if (!streetNodes.has(cellOf(nd.lon, nd.lat))) streetNodes.set(cellOf(nd.lon, nd.lat), []);
    streetNodes.get(cellOf(nd.lon, nd.lat))!.push(ed.a);
    if (ed.name >= 0 && !nodeName.has(ed.a)) nodeName.set(ed.a, ed.name);
  }
  const wardHomeNodes = new Map<string, number[]>();
  for (const list of streetNodes.values()) for (const i of list) {
    const wd = wardAt(g.nodes[i].lon, g.nodes[i].lat); if (!wd) continue;
    if (!wardHomeNodes.has(wd)) wardHomeNodes.set(wd, []);
    wardHomeNodes.get(wd)!.push(i);
  }
  let seed = 12345;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const wd of wardOut) {
    const cand = [...new Set(wardHomeNodes.get(wd.id) ?? [])];
    const k = Math.max(8, Math.min(60, Math.round((wd.pop ?? 0) / 2500)));
    for (let j = 0; j < k && cand.length; j++) {
      const i = cand.splice(Math.floor(rnd() * cand.length), 1)[0];
      const nm = nodeName.has(i) ? g.names[nodeName.get(i)!] : [null, null];
      places.push([+g.nodes[i].lon.toFixed(5), +g.nodes[i].lat.toFixed(5), 'home', wd.id, nm[0], nm[1], i, -1]);
    }
  }
  writeFileSync(join(APP_DATA, 'places.json'), JSON.stringify(places));
  copyFileSync(join(OUT_DIR, 'metro.geojson'), join(APP_DATA, 'metro.geojson'));
  const kinds: Record<string, number> = {};
  for (const p of places) kinds[p[2]] = (kinds[p[2]] ?? 0) + 1;
  const tot = chunkFiles.reduce((a, c) => a + c.bytes, 0);
  log(`graph: ${chunkFiles.length} chunks, ${(tot / 1e6).toFixed(1)} MB (largest ${(Math.max(...chunkFiles.map((c) => c.bytes)) / 1e6).toFixed(2)} MB); places ${places.length} ${JSON.stringify(kinds)}`);
}
