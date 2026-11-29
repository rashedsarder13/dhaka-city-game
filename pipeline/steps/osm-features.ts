/**
 * Step: turn the OSM cache into game layers.
 *   data/work/roads.geojson  — every highway way, with a game class
 *   data/work/water.geojson  — water polygons (incl. multipolygons) + waterway lines
 *   data/work/pois.geojson   — categorised POIs (nodes + centroids of named areas)
 *   data/work/osm-stats.json — tag statistics for the reports
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as turf from '@turf/turf';
import osmtogeojson from 'osmtogeojson';
import type { CityConfig } from '../config/dhaka.js';
import { log, warn } from '../lib/log.js';
import { WORK_DIR } from '../lib/paths.js';

type Tags = Record<string, string>;
interface CWay { id: number; tags?: Tags; refs: number[]; coords: [number, number][]; partial?: boolean }
interface CPoi { id: number; tags: Tags; lon: number; lat: number }
interface CRel { id: number; tags: Tags; members: { type: string; ref: number; role: string }[] }

export const readNdjson = <T>(p: string): T[] => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

/**
 * Game road classes (see DESIGN.md):
 *   arterial — motorway/trunk/primary (+links): fast when clear, jams hardest
 *   main     — secondary/tertiary (+links)
 *   street   — residential/unclassified/road
 *   goli     — living_street/service/track/pedestrian/path/footway/steps/cycleway/bridleway: the shortcut layer
 *   none     — not drivable / not built (construction, proposed, platforms, corridors…)
 */
export function gameClass(t: Tags): 'arterial' | 'main' | 'street' | 'goli' | 'none' {
  const h = t.highway;
  if (!h) return 'none';
  if (/^(motorway|trunk|primary)(_link)?$/.test(h)) return 'arterial';
  if (/^(secondary|tertiary)(_link)?$/.test(h)) return 'main';
  if (/^(residential|unclassified|road)$/.test(h)) return 'street';
  // Dhaka mappers use living_street widely for narrow lanes — those are the golis.
  if (/^(living_street|service|track|pedestrian|path|footway|steps|cycleway|bridleway)$/.test(h)) return 'goli';
  return 'none';
}

const BENGALI = /[ঀ-৿]/;
const LATIN = /[A-Za-z]/;
export function names(t: Tags) {
  const n = t.name;
  const bn = t['name:bn'] ?? (n && BENGALI.test(n) ? n : undefined);
  const en = t['name:en'] ?? (n && LATIN.test(n) && !BENGALI.test(n) ? n : undefined);
  return { name: n ?? null, name_bn: bn ?? null, name_en: en ?? null };
}

export function onewayOf(t: Tags): 1 | -1 | 0 {
  const o = t.oneway;
  if (o === 'yes' || o === '1' || o === 'true') return 1;
  if (o === '-1' || o === 'reverse') return -1;
  if (o === 'no') return 0;
  if (t.junction === 'roundabout' || t.junction === 'circular') return 1;
  if (/^motorway(_link)?$/.test(t.highway ?? '')) return 1;
  return 0;
}

/** POI categories used by the order generator and the journal. */
export function poiCategory(t: Tags): string | null {
  const a = t.amenity, s = t.shop, l = t.leisure, tr = t.tourism, b = t.building, o = t.office;
  if (a === 'restaurant' || a === 'fast_food' || a === 'cafe' || a === 'food_court' || s === 'bakery' || s === 'confectionery' || s === 'sweets') return 'food';
  if (a === 'hospital') return 'hospital';
  if (a === 'clinic' || a === 'doctors' || a === 'pharmacy' || s === 'chemist') return 'health';
  if (a === 'university' || a === 'college') return 'university';
  if (a === 'school' || a === 'kindergarten') return 'school';
  if (a === 'marketplace' || s === 'mall' || s === 'department_store' || s === 'supermarket') return 'market';
  if (s) return 'shop';
  if (a === 'place_of_worship') return 'worship';
  if (l === 'stadium' || (l === 'sports_centre' && t.name)) return 'stadium';
  if (l === 'park' || l === 'garden' || l === 'playground') return 'park';
  if (tr === 'museum' || tr === 'attraction' || t.historic || tr === 'artwork' || t.memorial) return 'landmark';
  if (tr === 'hotel' || tr === 'guest_house') return 'hotel';
  if (o || b === 'office' || b === 'commercial' || a === 'bank') return 'office';
  if (o === 'government' || a === 'townhall' || a === 'courthouse' || b === 'government' || a === 'police' || a === 'fire_station' || a === 'post_office') return 'government';
  if (a === 'bus_station' || t.public_transport === 'station' || t.railway === 'station' || a === 'ferry_terminal' || t.aeroway === 'aerodrome' || t.aeroway === 'terminal') return 'transport';
  if (a === 'fuel') return 'fuel';
  return null;
}

const isWaterArea = (t: Tags) => t.natural === 'water' || t.waterway === 'riverbank' || !!t.water || t.landuse === 'reservoir' || t.landuse === 'basin';
const WATERWAY_LINES = new Set(['river', 'canal', 'stream', 'drain', 'ditch']);

export async function osmFeatures(_city: CityConfig) {
  const dir = join(WORK_DIR, 'osm');
  const ways = readNdjson<CWay>(join(dir, 'ways.ndjson'));
  const pois = readNdjson<CPoi>(join(dir, 'pois.ndjson'));
  const rels = readNdjson<CRel>(join(dir, 'relations.ndjson'));
  const wayById = new Map(ways.map((w) => [w.id, w]));

  // ---------- roads ----------
  const roads: GeoJSON.Feature[] = [];
  const stats: Record<string, any> = { roadsByHighway: {}, roadsByClass: {}, kmByClass: {}, named: 0, nameBn: 0, nameEn: 0, oneway: 0, bridges: 0, tunnels: 0, partial: 0 };
  for (const w of ways) {
    const t = w.tags;
    if (!t?.highway || w.coords.length < 2) continue;
    const cls = gameClass(t);
    const nm = names(t);
    const f = turf.lineString(w.coords, {
      id: w.id, hw: t.highway, cls, ...nm,
      oneway: onewayOf(t), bridge: !!t.bridge && t.bridge !== 'no', tunnel: !!t.tunnel && t.tunnel !== 'no',
      layer: t.layer ? Number(t.layer) || 0 : 0, lanes: t.lanes ? Number(t.lanes) || null : null,
      surface: t.surface ?? null, access: t.access ?? null, service: t.service ?? null,
      flood_prone: t.flood_prone === 'yes' || undefined, partial: w.partial || undefined,
      refs: w.refs,
    });
    roads.push(f);
    const km = turf.length(f);
    stats.roadsByHighway[t.highway] = (stats.roadsByHighway[t.highway] ?? 0) + 1;
    stats.roadsByClass[cls] = (stats.roadsByClass[cls] ?? 0) + 1;
    stats.kmByClass[cls] = (stats.kmByClass[cls] ?? 0) + km;
    if (nm.name) stats.named++;
    if (nm.name_bn) stats.nameBn++;
    if (nm.name_en) stats.nameEn++;
    if (f.properties!.oneway) stats.oneway++;
    if (f.properties!.bridge) stats.bridges++;
    if (f.properties!.tunnel) stats.tunnels++;
    if (w.partial) stats.partial++;
  }
  stats.roadWays = roads.length;

  // ---------- water ----------
  // Feed only water-related elements to osmtogeojson so it assembles multipolygons for us.
  const waterRels = rels.filter((r) => r.tags.type === 'multipolygon' && isWaterArea(r.tags));
  const needWays = new Set<number>();
  for (const w of ways) if (w.tags && (isWaterArea(w.tags) || WATERWAY_LINES.has(w.tags.waterway))) needWays.add(w.id);
  let missingMembers = 0;
  for (const r of waterRels) for (const m of r.members) if (m.type === 'way') { if (wayById.has(m.ref)) needWays.add(m.ref); else missingMembers++; }
  const nodeEls = new Map<number, { type: 'node'; id: number; lat: number; lon: number }>();
  const wayEls: any[] = [];
  for (const id of needWays) {
    const w = wayById.get(id)!;
    w.refs.forEach((r, i) => nodeEls.set(r, { type: 'node', id: r, lon: w.coords[i][0], lat: w.coords[i][1] }));
    wayEls.push({ type: 'way', id: w.id, nodes: w.refs, tags: w.tags ?? {} });
  }
  const og = osmtogeojson({ elements: [...nodeEls.values(), ...wayEls, ...waterRels.map((r) => ({ type: 'relation', id: r.id, members: r.members, tags: r.tags }))] } as any, { flatProperties: true } as any);
  const water: GeoJSON.Feature[] = [];
  const waterStats: Record<string, number> = {};
  for (const f of og.features as GeoJSON.Feature[]) {
    const p = f.properties as any;
    const isArea = f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon';
    let kind: string | null = null;
    if (isArea && isWaterArea(p)) kind = p.water ?? (p.waterway === 'riverbank' ? 'river' : p.landuse ?? 'water');
    else if (!isArea && WATERWAY_LINES.has(p.waterway)) kind = p.waterway;
    if (!kind) continue;
    waterStats[kind] = (waterStats[kind] ?? 0) + 1;
    water.push({ type: 'Feature', geometry: f.geometry, properties: { id: p.id, kind, area: isArea, ...names(p) } });
  }
  if (missingMembers) warn(`water: ${missingMembers} multipolygon member ways lie outside the extract bbox (rings clipped/incomplete at the edge)`);
  stats.water = waterStats;
  stats.waterRelations = waterRels.length;

  // ---------- green / landuse areas and rail (map styling only) ----------
  const assemble = (wayPred: (t: Tags) => boolean, relPred: (t: Tags) => boolean) => {
    const rs = rels.filter((r) => r.tags.type === 'multipolygon' && relPred(r.tags));
    const ids = new Set<number>();
    for (const w of ways) if (w.tags && wayPred(w.tags)) ids.add(w.id);
    for (const r of rs) for (const m of r.members) if (m.type === 'way' && wayById.has(m.ref)) ids.add(m.ref);
    const nEl = new Map<number, any>();
    const wEl: any[] = [];
    for (const id of ids) {
      const w = wayById.get(id)!;
      w.refs.forEach((r, i) => nEl.set(r, { type: 'node', id: r, lon: w.coords[i][0], lat: w.coords[i][1] }));
      wEl.push({ type: 'way', id: w.id, nodes: w.refs, tags: w.tags ?? {} });
    }
    return (osmtogeojson({ elements: [...nEl.values(), ...wEl, ...rs.map((r) => ({ type: 'relation', id: r.id, members: r.members, tags: r.tags }))] } as any, { flatProperties: true } as any).features as GeoJSON.Feature[]);
  };
  const landKind = (t: Tags): string | null => {
    if (t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'recreation_ground' || t.landuse === 'village_green') return 'park';
    if (t.leisure === 'pitch' || t.leisure === 'stadium' || t.leisure === 'playground' || t.leisure === 'sports_centre') return 'pitch';
    if (t.landuse === 'grass' || t.landuse === 'meadow' || t.natural === 'grassland' || t.natural === 'scrub') return 'grass';
    if (t.landuse === 'forest' || t.natural === 'wood') return 'wood';
    if (t.landuse === 'cemetery' || t.amenity === 'grave_yard') return 'cemetery';
    if (t.landuse === 'farmland' || t.landuse === 'orchard' || t.landuse === 'plant_nursery') return 'farm';
    if (t.natural === 'wetland') return 'wetland';
    if (t.natural === 'sand' || t.natural === 'beach') return 'sand';
    if (t.aeroway === 'aerodrome') return 'airport';
    if (t.landuse === 'industrial') return 'industrial';
    return null;
  };
  const landuse: GeoJSON.Feature[] = [];
  for (const f of assemble((t) => !!landKind(t), (t) => !!landKind(t))) {
    if (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon') continue;
    const kind = landKind(f.properties as Tags);
    if (kind) landuse.push({ type: 'Feature', geometry: f.geometry, properties: { kind } });
  }
  const rail: GeoJSON.Feature[] = [];
  for (const w of ways) {
    const r = w.tags?.railway;
    if (!r || w.coords.length < 2 || !['rail', 'subway', 'light_rail', 'narrow_gauge'].includes(r)) continue;
    rail.push(turf.lineString(w.coords, { kind: r === 'subway' ? 'metro' : 'rail', bridge: !!w.tags!.bridge }));
  }
  stats.landuse = landuse.length;
  stats.rail = rail.length;

  // ---------- POIs ----------
  const poiOut: GeoJSON.Feature[] = [];
  const poiStats: Record<string, number> = {};
  const pushPoi = (osm: string, t: Tags, lon: number, lat: number) => {
    const cat = poiCategory(t);
    if (!cat) return;
    poiStats[cat] = (poiStats[cat] ?? 0) + 1;
    poiOut.push(turf.point([+lon.toFixed(6), +lat.toFixed(6)], { osm, cat, ...names(t), wikidata: t.wikidata ?? null, tags: pickTags(t) }));
  };
  for (const p of pois) pushPoi(`n${p.id}`, p.tags, p.lon, p.lat);
  for (const w of ways) {
    if (!w.tags || w.tags.highway || w.coords.length < 3) continue;
    const c = turf.centroid(turf.lineString(w.coords)).geometry.coordinates;
    pushPoi(`w${w.id}`, w.tags, c[0], c[1]);
  }
  for (const r of rels) {
    if (r.tags.type !== 'multipolygon') continue;
    const outer = r.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => wayById.get(m.ref)).filter(Boolean) as CWay[];
    if (!outer.length) continue;
    const c = turf.centroid(turf.multiPoint(outer.flatMap((w) => w.coords))).geometry.coordinates;
    pushPoi(`r${r.id}`, r.tags, c[0], c[1]);
  }
  stats.pois = poiStats;

  mkdirSync(WORK_DIR, { recursive: true });
  writeFileSync(join(WORK_DIR, 'roads.geojson'), JSON.stringify(turf.featureCollection(roads as any)));
  writeFileSync(join(WORK_DIR, 'water.geojson'), JSON.stringify(turf.featureCollection(water as any)));
  writeFileSync(join(WORK_DIR, 'pois.geojson'), JSON.stringify(turf.featureCollection(poiOut as any)));
  writeFileSync(join(WORK_DIR, 'landuse.geojson'), JSON.stringify(turf.featureCollection(landuse as any)));
  writeFileSync(join(WORK_DIR, 'rail.geojson'), JSON.stringify(turf.featureCollection(rail as any)));
  writeFileSync(join(WORK_DIR, 'osm-stats.json'), JSON.stringify(stats, null, 1));
  log(`osm-features: ${roads.length} roads (${Object.entries(stats.kmByClass).map(([k, v]) => `${k} ${(v as number).toFixed(0)} km`).join(', ')}), ${water.length} water features, ${poiOut.length} POIs`);
}

const KEEP = ['amenity', 'shop', 'cuisine', 'leisure', 'tourism', 'historic', 'office', 'building', 'religion', 'healthcare', 'opening_hours', 'brand', 'operator', 'addr:street', 'addr:city', 'website'];
function pickTags(t: Tags) {
  const o: Tags = {};
  for (const k of KEEP) if (t[k]) o[k] = t[k];
  return o;
}
