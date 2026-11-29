/**
 * Step: vector tiles → PMTiles archives for the game map.
 *   base.pmtiles            z10–12, whole extract (arterials/main roads, big water, big green)
 *   r{row}c{col}.pmtiles    z13–15, one archive per area chunk (all roads incl. golis)
 *   index.json              chunk bounds + zooms, read by the client
 * Archives are fetched whole by the client the first time the view needs them,
 * so the map streams by area and works on hosts without HTTP range support.
 * Tile layers: water, landuse, roads, rail, wards (ward + city boundary lines).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as turf from '@turf/turf';
import GeoJSONVTDefault, * as gvt from 'geojson-vt';
const GeoJSONVT: any = (gvt as any).GeoJSONVT ?? GeoJSONVTDefault;
// @ts-expect-error no types shipped
import vtpbf from 'vt-pbf';
import type { CityConfig } from '../config/dhaka.js';
import { log } from '../lib/log.js';
import { OUT_DIR, ROOT, WORK_DIR } from '../lib/paths.js';
import { lat2y, lon2x, writePmtiles, x2lon, y2lat } from '../lib/pmtiles-writer.js';

export const APP_DATA = join(ROOT, 'app', 'public', 'data');
const CHUNK_GRID = 3; // 3 × 3 area chunks for z13–15

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8')).features as GeoJSON.Feature[];
const fcOf = (features: GeoJSON.Feature[]) => ({ type: 'FeatureCollection' as const, features });

function slimRoads(fs: GeoJSON.Feature[], keep: (cls: string) => boolean) {
  return fs.filter((f) => f.properties!.cls !== 'none' && keep(f.properties!.cls)).map((f) => ({
    type: 'Feature' as const, geometry: f.geometry,
    properties: { cls: f.properties!.cls, hw: f.properties!.hw, bridge: f.properties!.bridge ? 1 : 0, tunnel: f.properties!.tunnel ? 1 : 0, oneway: f.properties!.oneway, layer: f.properties!.layer },
  }));
}

export async function tiles(city: CityConfig) {
  const [w, s, e, n] = city.extractBbox;
  const roads = read(join(WORK_DIR, 'roads.geojson'));
  const water = read(join(WORK_DIR, 'water.geojson'));
  const land = read(join(WORK_DIR, 'landuse.geojson'));
  const rail = read(join(WORK_DIR, 'rail.geojson'));
  const wards = read(join(OUT_DIR, 'wards.geojson'));
  const cityOut = read(join(OUT_DIR, 'city.geojson'));

  const area = (f: GeoJSON.Feature) => (f.geometry.type.endsWith('Polygon') ? turf.area(f as any) : 0);
  const waterSlim = water.map((f) => ({ ...f, properties: { kind: f.properties!.kind, area: f.properties!.area ? 1 : 0 } }));
  const landSlim = land.map((f) => ({ ...f, properties: { kind: f.properties!.kind } }));
  const boundaryLines: GeoJSON.Feature[] = [
    ...wards.map((f) => ({ type: 'Feature' as const, geometry: (turf.polygonToLine(f as any) as any).geometry ?? (turf.polygonToLine(f as any) as any).features?.[0]?.geometry, properties: { kind: 'ward' } })),
    ...cityOut.map((f) => ({ type: 'Feature' as const, geometry: (turf.polygonToLine(f as any) as any).geometry ?? (turf.polygonToLine(f as any) as any).features?.[0]?.geometry, properties: { kind: 'city' } })),
  ].filter((f) => f.geometry);

  const opts = (maxZoom: number) => ({ maxZoom, indexMaxZoom: 5, indexMaxPoints: 100000, tolerance: 3, extent: 4096, buffer: 64 });
  const low = {
    water: new GeoJSONVT(fcOf(waterSlim.filter((f) => !f.properties.area ? ['river', 'canal'].includes(f.properties.kind) : area(f) > 20000)) as any, opts(12) as any),
    landuse: new GeoJSONVT(fcOf(landSlim.filter((f) => area(f) > 40000)) as any, opts(12) as any),
    roads: new GeoJSONVT(fcOf(slimRoads(roads, (c) => c === 'arterial' || c === 'main')) as any, opts(12) as any),
    rail: new GeoJSONVT(fcOf(rail) as any, opts(12) as any),
    wards: new GeoJSONVT(fcOf(boundaryLines) as any, opts(12) as any),
  };
  const high = {
    water: new GeoJSONVT(fcOf(waterSlim) as any, opts(15) as any),
    landuse: new GeoJSONVT(fcOf(landSlim) as any, opts(15) as any),
    roads: new GeoJSONVT(fcOf(slimRoads(roads, () => true)) as any, opts(15) as any),
    rail: new GeoJSONVT(fcOf(rail) as any, opts(15) as any),
    wards: new GeoJSONVT(fcOf(boundaryLines) as any, opts(15) as any),
  };

  const tileAt = (idx: Record<string, any>, z: number, x: number, y: number): Uint8Array | null => {
    const layers: Record<string, any> = {};
    let any = false;
    for (const [name, vt] of Object.entries(idx)) {
      const t = vt.getTile(z, x, y);
      if (t && t.features.length) { layers[name] = t; any = true; }
    }
    return any ? vtpbf.fromGeojsonVt(layers, { version: 2 }) : null;
  };

  rmSync(join(APP_DATA, 'tiles'), { recursive: true, force: true });
  mkdirSync(join(APP_DATA, 'tiles'), { recursive: true });
  const vectorLayers = Object.keys(high).map((id) => ({ id, fields: {} }));
  const meta = (name: string, minzoom: number, maxzoom: number) => ({
    name, vector_layers: vectorLayers.map((l) => ({ ...l, minzoom, maxzoom })),
    attribution: '© OpenStreetMap contributors (ODbL); wards: DGHS; city outline: BBS/OCHA',
  });

  // ---- base: z10–12 ----
  const base = new Map<string, Uint8Array>();
  for (let z = 10; z <= 12; z++) {
    for (let x = lon2x(w, z); x <= lon2x(e, z); x++) for (let y = lat2y(n, z); y <= lat2y(s, z); y++) {
      const t = tileAt(low, z, x, y);
      if (t) base.set(`${z}/${x}/${y}`, t);
    }
  }
  const center: [number, number, number] = [90.39, 23.76, 12];
  const files: { file: string; minzoom: number; maxzoom: number; bounds: number[]; bytes: number; tiles: number }[] = [];
  const writeArchive = (file: string, tilesMap: Map<string, Uint8Array>, minzoom: number, maxzoom: number, bounds: [number, number, number, number]) => {
    const buf = writePmtiles({ tiles: tilesMap, minZoom: minzoom, maxZoom: maxzoom, bounds, center, metadata: meta(file, minzoom, maxzoom) });
    writeFileSync(join(APP_DATA, 'tiles', file), buf);
    files.push({ file, minzoom, maxzoom, bounds, bytes: buf.length, tiles: tilesMap.size });
  };
  writeArchive('base.pmtiles', base, 10, 12, [w, s, e, n]);

  // ---- chunks: z13–15, assigned by tile centre ----
  const dx = (e - w) / CHUNK_GRID, dy = (n - s) / CHUNK_GRID;
  const chunks = new Map<string, Map<string, Uint8Array>>();
  for (let z = 13; z <= 15; z++) {
    for (let x = lon2x(w, z); x <= lon2x(e, z); x++) for (let y = lat2y(n, z); y <= lat2y(s, z); y++) {
      const cx = (x2lon(x, z) + x2lon(x + 1, z)) / 2, cy = (y2lat(y, z) + y2lat(y + 1, z)) / 2;
      const col = Math.min(CHUNK_GRID - 1, Math.max(0, Math.floor((cx - w) / dx)));
      const row = Math.min(CHUNK_GRID - 1, Math.max(0, Math.floor((n - cy) / dy)));
      const t = tileAt(high, z, x, y);
      if (!t) continue;
      const k = `r${row}c${col}`;
      if (!chunks.has(k)) chunks.set(k, new Map());
      chunks.get(k)!.set(`${z}/${x}/${y}`, t);
    }
  }
  for (const [k, m] of chunks) {
    const row = Number(k[1]), col = Number(k[3]);
    writeArchive(`${k}.pmtiles`, m, 13, 15, [w + col * dx, n - (row + 1) * dy, w + (col + 1) * dx, n - row * dy]);
  }
  const index = { version: 1, generated: new Date().toISOString(), bbox: city.extractBbox, grid: CHUNK_GRID, base: 'base.pmtiles', baseMaxZoom: 12, chunkMinZoom: 13, chunkMaxZoom: 15, archives: files };
  writeFileSync(join(APP_DATA, 'tiles', 'index.json'), JSON.stringify(index, null, 1));
  const total = files.reduce((a, f) => a + f.bytes, 0);
  log(`tiles: ${files.length} archives, ${files.reduce((a, f) => a + f.tiles, 0)} tiles, ${(total / 1e6).toFixed(1)} MB total; base ${(files[0].bytes / 1e6).toFixed(2)} MB; largest chunk ${(Math.max(...files.slice(1).map((f) => f.bytes)) / 1e6).toFixed(2)} MB`);
}
