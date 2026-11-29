/**
 * Step: ward and thana polygons.
 *
 * Wards  — DGHS EPI GIS dashboard layers (DNCC 54, DSCC 75), the only open
 *          source found with the current 129-ward scheme.
 * Thanas — BBS/OCHA admin3 (2020) polygons for the 41 thanas that existed
 *          then; thanas created later are derived ONLY when Census 2022 says
 *          they consist of whole wards (then: union of those wards, subtracted
 *          from the old parent). Anything else is reported as missing — never
 *          approximated.
 * City   — COD-AB 2026 (BBS) DNCC / DSCC outlines, used to clip thanas and to
 *          cross-check the ward layers.
 *
 * Outputs: data/out/{wards,thanas,city}.geojson, data/work/boundaries-check.json
 */
import AdmZip from 'adm-zip';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CityConfig } from '../config/dhaka.js';
import { fetchSource } from '../lib/download.js';
import { clean, difference, dropSlivers, fc, intersect, km2, parseJsObjectLiteral, roundCoords, union, type Poly } from '../lib/geo.js';
import { log, warn } from '../lib/log.js';
import { CURATED_DIR, OUT_DIR, WORK_DIR } from '../lib/paths.js';
import type { Census } from './census.js';
import * as turf from '@turf/turf';

export interface CuratedThana { id: string; en: string; bn: string; bnSource?: string; census: string[]; dmp: string; bbs2020: string | null }

const SLIVER_KM2 = 0.02;

export function loadCuratedThanas(): CuratedThana[] {
  return JSON.parse(readFileSync(join(CURATED_DIR, 'thanas.json'), 'utf8')).thanas;
}

async function loadWards(city: CityConfig, cc: 'DNCC' | 'DSCC', sourceId: string, errors: string[]): Promise<Poly[]> {
  let path: string;
  try {
    path = await fetchSource(sourceId, city.sources[sourceId]);
  } catch (e) {
    errors.push(`${cc} ward layer unavailable: ${(e as Error).message}`);
    warn(`${cc} ward layer unavailable — ${(e as Error).message}`);
    return [];
  }
  const data = parseJsObjectLiteral(readFileSync(path, 'utf8'));
  const out: Poly[] = [];
  for (const f of data.features as Poly[]) {
    const p = f.properties as any;
    // The fallback mirror holds both corporations in one file, with normalised property names.
    if (p.city_corp && p.city_corp !== cc) continue;
    const no = Number(String(p.ward_no).replace(/\D/g, ''));
    if (!Number.isFinite(no) || no <= 0) { errors.push(`${cc}: unparseable ward_no ${p.ward_no}`); continue; }
    out.push(clean({
      type: 'Feature', geometry: f.geometry,
      properties: { id: `${cc}-${String(no).padStart(2, '0')}`, cc, ward: no, zone: p.cc_zone ?? p.zone ?? null, dghsWardId: p.ward_id ?? p.dghs_ward_id ?? null, dghsPopulation: p.population ?? null },
    }));
  }
  return out;
}

function loadCityOutlines(zipPath: string): Record<'DNCC' | 'DSCC', Poly> {
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntry('bgd_admin3.geojson');
  if (!entry) throw new Error('bgd_admin3.geojson missing from COD-AB zip');
  const d = JSON.parse(entry.getData().toString('utf8'));
  const get = (name: string) => {
    const f = d.features.find((x: any) => x.properties.adm3_name === name && x.properties.adm2_name === 'Dhaka');
    if (!f) throw new Error(`COD-AB: "${name}" not found`);
    return { type: 'Feature', geometry: f.geometry, properties: { name, pcode: f.properties.adm3_pcode, validOn: f.properties.valid_on, version: f.properties.version } } as Poly;
  };
  return { DNCC: get('Dhaka North City Corporation'), DSCC: get('Dhaka South City Corporation') };
}

export async function boundaries(city: CityConfig) {
  const census: Census = JSON.parse(readFileSync(join(OUT_DIR, 'census2022.json'), 'utf8'));
  const curated = loadCuratedThanas();
  const errors: string[] = [];

  // ---------- city outlines ----------
  const cityOut = loadCityOutlines(await fetchSource('codab', city.sources.codab));
  const cityAll = union([cityOut.DNCC, cityOut.DSCC])!;

  // ---------- wards ----------
  const wards: Poly[] = [
    ...(await loadWards(city, 'DNCC', 'dghsDncc', errors)),
    ...(await loadWards(city, 'DSCC', 'dghsDscc', errors)),
  ];
  // census pop + thana membership per ward
  const thanaIdByCensus = new Map<string, string>();
  for (const t of curated) for (const c of t.census) thanaIdByCensus.set(c, t.id);
  const censusWard = new Map<string, { pop: number; thanas: string[]; parts: { thana: string; pop: number }[] }>();
  for (const tp of census.thanaParts) {
    const tid = thanaIdByCensus.get(`${tp.cc}:${tp.name}`);
    if (!tid) errors.push(`census thana "${tp.cc}:${tp.name}" has no entry in data/curated/thanas.json`);
    for (const w of tp.wards) {
      const k = `${w.cc}-${String(w.ward).padStart(2, '0')}`;
      const e = censusWard.get(k) ?? { pop: 0, thanas: [], parts: [] };
      e.pop += w.pop;
      e.thanas.push(tid ?? `?${tp.name}`);
      e.parts.push({ thana: tid ?? `?${tp.name}`, pop: w.pop });
      censusWard.set(k, e);
    }
  }
  for (const w of wards) {
    const p = w.properties as any;
    const c = censusWard.get(p.id);
    p.censusPop2022 = c?.pop ?? null;
    p.thanas = c?.thanas ?? [];
    p.areaKm2 = +km2(w).toFixed(3);
    if (!c) errors.push(`ward ${p.id} (DGHS) has no Census 2022 entry`);
  }

  // ward layer vs COD-AB outline, per city corporation
  const wardVsCity: Record<string, unknown> = {};
  for (const cc of ['DNCC', 'DSCC'] as const) {
    const ws = wards.filter((w) => (w.properties as any).cc === cc);
    if (!ws.length) { wardVsCity[cc] = { available: false }; continue; }
    const u = union(ws)!;
    const inter = intersect(u, cityOut[cc]);
    const uni = union([u, cityOut[cc]]);
    wardVsCity[cc] = {
      available: true, wardUnionKm2: +km2(u).toFixed(2), codabKm2: +km2(cityOut[cc]).toFixed(2),
      iou: +(km2(inter) / km2(uni)).toFixed(4),
    };
  }

  // ---------- thanas ----------
  const gbPath = await fetchSource('geoboundariesAdm3', city.sources.geoboundariesAdm3);
  const gb = JSON.parse(readFileSync(gbPath, 'utf8'));
  const [bw, bs, be, bn] = city.extractBbox;
  const gbDhaka: Poly[] = gb.features.filter((f: Poly) => {
    const [x, y] = turf.centroid(f).geometry.coordinates;
    return x > bw && x < be && y > bs && y < bn;
  });
  const gbByName = new Map<string, Poly>(gbDhaka.map((f) => [(f.properties as any).shapeName, f]));

  type Unit = { id: string; covers: string[]; method: string; geom: Poly; note?: string };
  const units: Unit[] = [];
  const usedGb = new Set<string>();
  for (const t of curated) {
    if (!t.bbs2020) continue;
    const g = gbByName.get(t.bbs2020);
    if (!g) { errors.push(`thana ${t.id}: BBS 2020 polygon "${t.bbs2020}" not found`); continue; }
    usedGb.add(t.bbs2020);
    units.push({ id: t.id, covers: [t.id], method: 'bbs2020', geom: g });
  }
  // Old polygons that no longer map to one thana (e.g. Uttara → East + West)
  const retired = JSON.parse(readFileSync(join(CURATED_DIR, 'thanas.json'), 'utf8'))._bbs2020_retired ?? {};
  for (const name of Object.keys(retired)) {
    const g = gbByName.get(name);
    if (!g) { errors.push(`retired BBS 2020 polygon "${name}" not found`); continue; }
    usedGb.add(name);
    units.push({ id: `${name.toLowerCase()}-2020`, covers: [], method: 'bbs2020-retired', geom: g, note: retired[name] });
  }
  for (const f of gbDhaka) {
    const n = (f.properties as any).shapeName;
    if (!usedGb.has(n) && km2(intersect(f, cityAll)) > SLIVER_KM2) warn(`BBS 2020 polygon "${n}" overlaps the city but is not mapped to any thana`);
  }

  // Newer thanas: derive from whole wards where the census allows it.
  const wardById = new Map(wards.map((w) => [(w.properties as any).id, w]));
  const missing: { id: string; reason: string; partialWards: string[]; candidateParents: string[] }[] = [];
  for (const t of curated.filter((x) => !x.bbs2020)) {
    const tps = census.thanaParts.filter((tp) => t.census.includes(`${tp.cc}:${tp.name}`));
    const ws = tps.flatMap((tp) => tp.wards.map((w) => ({ id: `${w.cc}-${String(w.ward).padStart(2, '0')}`, part: w.part })));
    const partial = ws.filter((w) => w.part).map((w) => w.id);
    const geoms = ws.map((w) => wardById.get(w.id)).filter(Boolean) as Poly[];
    // Which old polygons does this thana's census area fall in? (for the report)
    const parents = new Set<string>();
    for (const g of geoms) for (const u of units) if (u.method.startsWith('bbs2020') && km2(intersect(g, u.geom)) > 0.1 * km2(g)) parents.add(u.id);
    if (partial.length === 0 && geoms.length === ws.length && ws.length > 0) {
      const g = union(geoms)!;
      units.push({ id: t.id, covers: [t.id], method: 'census-whole-wards', geom: g, note: `Union of ${ws.map((w) => w.id).join(', ')} (Census 2022 lists only whole wards)` });
    } else {
      const reason = geoms.length < ws.length
        ? `ward polygons not available (${ws.filter((w) => !wardById.has(w.id)).map((w) => w.id).join(', ')})`
        : `census lists split ward(s) ${partial.join(', ')}; no open source has the split line`;
      missing.push({ id: t.id, reason, partialWards: partial, candidateParents: [...parents] });
    }
  }
  // Subtract derived thanas from their old parents; clip all to the city.
  const derived = union(units.filter((u) => u.method === 'census-whole-wards').map((u) => u.geom));
  for (const u of units) {
    let g: Poly | null = u.geom;
    if (u.method.startsWith('bbs2020')) g = difference(g, derived);
    g = intersect(g!, cityAll);
    u.geom = dropSlivers(g, SLIVER_KM2) ?? u.geom;
  }
  // Mark old polygons that still contain a not-yet-split newer thana.
  const mayInclude: Record<string, string[]> = {};
  for (const m of missing) for (const p of m.candidateParents) (mayInclude[p] ??= []).push(m.id);
  for (const u of units) {
    if (mayInclude[u.id]) u.covers.push(...mayInclude[u.id].filter((x) => !u.covers.includes(x)));
  }

  // ---------- cross-check: ward ∩ thana pieces vs census membership ----------
  const pieceMismatches: string[] = [];
  const pieceTable: { ward: string; unit: string; km2: number; share: number; censusOk: boolean }[] = [];
  for (const w of wards) {
    const wp = w.properties as any;
    const wa = km2(w);
    for (const u of units) {
      const a = km2(intersect(w, u.geom));
      if (a < SLIVER_KM2 || a / wa < 0.03) continue;
      const ok = u.covers.some((c) => wp.thanas.includes(c)) || u.covers.length === 0;
      pieceTable.push({ ward: wp.id, unit: u.id, km2: +a.toFixed(3), share: +(a / wa).toFixed(3), censusOk: ok });
      if (!ok) pieceMismatches.push(`${wp.id}: ${(100 * a / wa).toFixed(0)}% (${a.toFixed(2)} km²) falls in thana polygon "${u.id}", but Census 2022 assigns this ward to ${wp.thanas.join(' + ') || 'nothing'}`);
    }
  }

  // ---------- write ----------
  mkdirSync(OUT_DIR, { recursive: true });
  const curatedById = new Map(curated.map((t) => [t.id, t]));
  const wardsOfThana = (t: CuratedThana) => census.thanaParts
    .filter((tp) => t.census.includes(`${tp.cc}:${tp.name}`))
    .flatMap((tp) => tp.wards.filter((w) => w.ward !== 98).map((w) => `${w.cc}-${String(w.ward).padStart(2, '0')}`));
  const MAJOR = 0.10; // a disagreement covering ≥10 % of a ward makes a polygon non-exact
  const mismatchByUnit = new Map<string, string[]>();
  const major = new Map<string, string[]>();
  const addMajor = (unit: string, msg: string) => major.set(unit, [...(major.get(unit) ?? []), msg]);
  for (const p of pieceTable) {
    if (p.censusOk) continue;
    mismatchByUnit.set(p.unit, [...(mismatchByUnit.get(p.unit) ?? []), p.ward]);
    if (p.share >= MAJOR) addMajor(p.unit, `${Math.round(p.share * 100)}% of ${p.ward} lies inside, census assigns it elsewhere`);
  }
  // The other direction: a ward the census puts wholly in this thana should mostly lie inside its polygon.
  for (const t of curated) {
    const u = units.find((x) => x.id === t.id);
    if (!u) continue;
    for (const tp of census.thanaParts.filter((x) => t.census.includes(`${x.cc}:${x.name}`))) {
      for (const w of tp.wards) {
        if (w.part || w.ward === 98) continue;
        const wid = `${w.cc}-${String(w.ward).padStart(2, '0')}`;
        if (!wardById.has(wid)) continue;
        const share = pieceTable.find((p) => p.ward === wid && p.unit === u.id)?.share ?? 0;
        if (share < 1 - MAJOR) addMajor(u.id, `census puts all of ${wid} here, polygon holds ${Math.round(share * 100)}%`);
      }
    }
  }
  const thanaFeatures = units.map((u) => {
    const t = curatedById.get(u.id);
    const ownPolygon = (u.method === 'bbs2020' || u.method === 'census-whole-wards') && u.covers.length === 1;
    const unvalidatedWards = t ? wardsOfThana(t).filter((w) => !wardById.has(w)) : [];
    const majorMismatches = major.get(u.id) ?? [];
    // Exact = own polygon AND every census ward could be checked AND no major disagreement with the census.
    const exact = ownPolygon && unvalidatedWards.length === 0 && majorMismatches.length === 0;
    return roundCoords({
      ...u.geom,
      properties: {
        id: u.id, en: t?.en ?? u.id, bn: t?.bn ?? null, method: u.method, ownPolygon, exact,
        covers: u.covers,
        unvalidatedWards,
        mismatchWards: mismatchByUnit.get(u.id) ?? [],
        majorMismatches,
        note: [
          u.note,
          !ownPolygon ? `Boundary predates the split; also contains ${u.covers.filter((c) => c !== u.id).join(', ')}` : null,
          unvalidatedWards.length ? `Not validated: ward polygons missing for ${unvalidatedWards.join(', ')}; may still contain a newer thana` : null,
          majorMismatches.length ? `Disagrees with Census 2022: ${majorMismatches.join('; ')}` : null,
        ].filter(Boolean).join(' · ') || null,
        areaKm2: +km2(u.geom).toFixed(3),
        censusPop2022: census.thanaParts.filter((tp) => t?.census.includes(`${tp.cc}:${tp.name}`)).reduce((a, tp) => a + tp.pop, 0) || null,
      },
    });
  });
  writeFileSync(join(OUT_DIR, 'wards.geojson'), JSON.stringify(fc(wards.map((w) => roundCoords(w)))));
  writeFileSync(join(OUT_DIR, 'thanas.geojson'), JSON.stringify(fc(thanaFeatures)));
  writeFileSync(join(OUT_DIR, 'city.geojson'), JSON.stringify(fc([cityOut.DNCC, cityOut.DSCC].map((f) => roundCoords(f)))));

  const check = {
    errors, wardVsCity, missingThanas: missing, pieceMismatches, pieceTable,
    units: thanaFeatures.map((f) => f.properties),
    wardCounts: Object.fromEntries((['DNCC', 'DSCC'] as const).map((cc) => {
      const nos = wards.filter((w) => (w.properties as any).cc === cc).map((w) => (w.properties as any).ward as number);
      return [cc, { count: nos.length, distinct: new Set(nos).size, numbers: [...nos].sort((a, b) => a - b) }];
    })),
  };
  mkdirSync(WORK_DIR, { recursive: true });
  writeFileSync(join(WORK_DIR, 'boundaries-check.json'), JSON.stringify(check, null, 1));
  log(`boundaries: ${wards.length} wards, ${thanaFeatures.filter((f) => f.properties!.exact).length} exact thana polygons, ${missing.length} thanas without polygon, ${pieceMismatches.length} ward/thana mismatches`);
  return check;
}
