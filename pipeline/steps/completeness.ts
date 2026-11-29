/**
 * Step: OSM completeness per thana polygon and per ward.
 * Metrics: road km / km² (drivable classes), goli km / km², buildings / km²,
 * buildings per 1,000 residents (Census 2022), share of named road length,
 * POIs / km². Areas well below the city median on the population-normalised
 * metrics are flagged as "looks thin" — a heuristic, stated as such.
 * Outputs: data/work/completeness.json, reports/osm_completeness.md
 */
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import * as turf from '@turf/turf';
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import type { CityConfig } from '../config/dhaka.js';
import { log } from '../lib/log.js';
import { OUT_DIR, REPORTS_DIR, WORK_DIR } from '../lib/paths.js';

type Area = { id: string; label: string; f: Feature<Polygon | MultiPolygon>; bbox: number[]; km2: number; pop: number | null; note?: string };
type Acc = { roadKm: number; goliKm: number; namedKm: number; buildings: number; pois: number };

export function median(xs: number[]) {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function locator(areas: Area[]) {
  return (x: number, y: number): number => {
    for (let i = 0; i < areas.length; i++) {
      const b = areas[i].bbox;
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (turf.booleanPointInPolygon([x, y], areas[i].f)) return i;
    }
    return -1;
  };
}

async function measure(areas: Area[]): Promise<Acc[]> {
  const acc: Acc[] = areas.map(() => ({ roadKm: 0, goliKm: 0, namedKm: 0, buildings: 0, pois: 0 }));
  const loc = locator(areas);
  const roads = JSON.parse(readFileSync(join(WORK_DIR, 'roads.geojson'), 'utf8')).features;
  for (const r of roads) {
    const p = r.properties;
    if (p.cls === 'none') continue;
    const c = r.geometry.coordinates as [number, number][];
    for (let i = 1; i < c.length; i++) {
      const i0 = loc((c[i - 1][0] + c[i][0]) / 2, (c[i - 1][1] + c[i][1]) / 2);
      if (i0 < 0) continue;
      const km = turf.distance(c[i - 1], c[i]);
      if (p.cls === 'goli') acc[i0].goliKm += km; else acc[i0].roadKm += km;
      if (p.name) acc[i0].namedKm += km;
    }
  }
  const rl = createInterface({ input: createReadStream(join(WORK_DIR, 'osm', 'buildings.csv')) });
  let first = true;
  for await (const line of rl) {
    if (first) { first = false; continue; }
    const [, lon, lat] = line.split(',');
    const i0 = loc(+lon, +lat);
    if (i0 >= 0) acc[i0].buildings++;
  }
  for (const p of JSON.parse(readFileSync(join(WORK_DIR, 'pois.geojson'), 'utf8')).features) {
    const i0 = loc(p.geometry.coordinates[0], p.geometry.coordinates[1]);
    if (i0 >= 0) acc[i0].pois++;
  }
  return acc;
}

function rows(areas: Area[], acc: Acc[]) {
  const r = areas.map((a, i) => {
    const m = acc[i];
    return {
      id: a.id, label: a.label, km2: +a.km2.toFixed(2), pop: a.pop,
      roadKmPerKm2: +(m.roadKm / a.km2).toFixed(1), goliKmPerKm2: +(m.goliKm / a.km2).toFixed(1),
      buildingsPerKm2: Math.round(m.buildings / a.km2), buildingsPer1kPop: a.pop ? +(1000 * m.buildings / a.pop).toFixed(1) : null,
      roadMPerCapita: a.pop ? +(1000 * (m.roadKm + m.goliKm) / a.pop).toFixed(2) : null,
      namedShare: +(m.namedKm / Math.max(1e-9, m.roadKm + m.goliKm)).toFixed(2), poisPerKm2: +(m.pois / a.km2).toFixed(1),
      buildings: m.buildings, roadKm: +(m.roadKm + m.goliKm).toFixed(1), note: a.note, flags: [] as string[],
    };
  });
  const med = {
    roadKmPerKm2: median(r.map((x) => x.roadKmPerKm2)), buildingsPer1kPop: median(r.map((x) => x.buildingsPer1kPop ?? NaN)),
    roadMPerCapita: median(r.map((x) => x.roadMPerCapita ?? NaN)), buildingsPerKm2: median(r.map((x) => x.buildingsPerKm2)), namedShare: median(r.map((x) => x.namedShare)),
  };
  for (const x of r) {
    if (x.buildingsPer1kPop != null && x.buildingsPer1kPop < 0.5 * med.buildingsPer1kPop) x.flags.push(`buildings/1k pop ${x.buildingsPer1kPop} < ½ median (${med.buildingsPer1kPop.toFixed(1)})`);
    if (x.roadMPerCapita != null && x.roadMPerCapita < 0.5 * med.roadMPerCapita) x.flags.push(`road m/person ${x.roadMPerCapita} < ½ median (${med.roadMPerCapita.toFixed(2)})`);
    if (x.roadKmPerKm2 < 0.4 * med.roadKmPerKm2) x.flags.push(`road density ${x.roadKmPerKm2} km/km² < 40 % of median (${med.roadKmPerKm2.toFixed(1)})`);
  }
  return { rows: r, median: med };
}

export async function completeness(_city: CityConfig) {
  const thanas = JSON.parse(readFileSync(join(OUT_DIR, 'thanas.geojson'), 'utf8')).features;
  const wards = JSON.parse(readFileSync(join(OUT_DIR, 'wards.geojson'), 'utf8')).features;
  const census = JSON.parse(readFileSync(join(OUT_DIR, 'census2022.json'), 'utf8'));
  const mk = (f: any, id: string, label: string, pop: number | null, note?: string): Area => ({ id, label, f, bbox: turf.bbox(f), km2: turf.area(f) / 1e6, pop, note });
  // Population of a polygon that covers several thanas = sum of those thanas.
  const popOf = (ids: string[]) => {
    const cur = JSON.parse(readFileSync(join(process.cwd(), 'data', 'curated', 'thanas.json'), 'utf8')).thanas;
    let s = 0;
    for (const id of ids) { const t = cur.find((x: any) => x.id === id); if (!t) return null; s += census.thanaParts.filter((tp: any) => t.census.includes(`${tp.cc}:${tp.name}`)).reduce((a: number, tp: any) => a + tp.pop, 0); }
    return s || null;
  };
  const tAreas = thanas.map((f: any) => mk(f, f.properties.id, f.properties.en, popOf(f.properties.covers), f.properties.exact ? undefined : 'polygon not exact'));
  const wAreas = wards.map((f: any) => mk(f, f.properties.id, `${f.properties.cc} ward ${f.properties.ward}`, f.properties.censusPop2022));
  const t = rows(tAreas, await measure(tAreas));
  const w = rows(wAreas, await measure(wAreas));
  mkdirSync(WORK_DIR, { recursive: true });
  writeFileSync(join(WORK_DIR, 'completeness.json'), JSON.stringify({ thanas: t, wards: w }, null, 1));

  const L: string[] = [];
  L.push('# OSM completeness', '', `Generated by \`npm run data\` (step \`completeness\`) on ${new Date().toISOString().slice(0, 10)} from the Geofabrik extract. Road = drivable classes (arterial/main/street); goli = living_street/service/track/path/footway/etc.`, '');
  L.push('**How to read this.** There is no ground truth for "complete", so these are relative signals. An area is flagged *looks thin* when its population-normalised building count or road length is below half the city median, or its road density is below 40 % of the median. River/char land, the Cantonment and the airport are legitimately sparse; flags there are expected and noted.', '');
  const table = (title: string, res: ReturnType<typeof rows>) => {
    L.push(`## ${title}`, '', `City medians: road ${res.median.roadKmPerKm2.toFixed(1)} km/km², buildings ${Math.round(res.median.buildingsPerKm2)}/km², ${res.median.buildingsPer1kPop.toFixed(1)} buildings per 1,000 residents, ${res.median.roadMPerCapita.toFixed(2)} m of road per resident, ${Math.round(100 * res.median.namedShare)} % of road length named.`, '');
    L.push('| area | km² | pop 2022 | road km/km² | goli km/km² | bldg/km² | bldg/1k pop | road m/person | named % | POI/km² | flags |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const x of [...res.rows].sort((a, b) => b.flags.length - a.flags.length || a.label.localeCompare(b.label))) {
      L.push(`| ${x.label}${x.note ? ` *(${x.note})*` : ''} | ${x.km2} | ${x.pop?.toLocaleString('en') ?? '—'} | ${x.roadKmPerKm2} | ${x.goliKmPerKm2} | ${x.buildingsPerKm2} | ${x.buildingsPer1kPop ?? '—'} | ${x.roadMPerCapita ?? '—'} | ${Math.round(100 * x.namedShare)} | ${x.poisPerKm2} | ${x.flags.length ? '⚠ ' + x.flags.join('; ') : ''} |`);
    }
    L.push('');
  };
  table(`Per thana polygon (${t.rows.length})`, t);
  table(`Per ward (${w.rows.length}${w.rows.length < 129 ? ' — DSCC ward layer missing' : ''})`, w);
  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(join(REPORTS_DIR, 'osm_completeness.md'), L.join('\n'));
  log(`completeness: ${t.rows.filter((x) => x.flags.length).length}/${t.rows.length} thana polygons and ${w.rows.filter((x) => x.flags.length).length}/${w.rows.length} wards flagged`);
}
