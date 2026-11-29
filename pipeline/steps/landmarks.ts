/**
 * Step: landmarks.
 *  1. Curated list (data/curated/landmarks.json): names/categories by hand;
 *     coordinates + Bangla names resolved independently from OSM and Wikidata.
 *     verified = both sources found AND they agree within tolM (default 300 m).
 *  2. Automatic layer: every OSM feature in the city that carries a wikidata=*
 *     tag, checked against that item's Wikidata coordinate the same way.
 * Outputs: data/out/landmarks.geojson, data/work/landmarks-resolution.json,
 *          reports/landmarks.md
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as turf from '@turf/turf';
import type { CityConfig } from '../config/dhaka.js';
import { getJsonCached, sleep } from '../lib/http.js';
import { log, warn } from '../lib/log.js';
import { CURATED_DIR, OUT_DIR, REPORTS_DIR, WORK_DIR } from '../lib/paths.js';
import { names, poiCategory, readNdjson } from './osm-features.js';

type Tags = Record<string, string>;
interface Curated {
  id: string; en: string; cat: string; search?: string; osmName?: string; wikidata?: string; osm?: string; tolM?: number; aka?: string[];
  /** Do not place on the map; the reason is reported. */
  hold?: string;
  /** Second source when Wikidata has no coordinate: an official address near a known Wikidata place. */
  check?: { type: 'official-address'; source: string; address: string; nearWikidata: string; withinM: number };
}
interface OsmFeat { osm: string; tags: Tags; lon: number; lat: number; kind: 'node' | 'way' | 'relation'; rings?: [number, number][][] }
interface WdItem { qid: string; en?: string; bn?: string; lon?: number; lat?: number; desc?: string }

const NAME_KEYS = ['name', 'name:en', 'alt_name', 'official_name', 'old_name', 'short_name', 'alt_name:en', 'official_name:en'];

export function buildOsmIndex(dir: string): OsmFeat[] {
  const out: OsmFeat[] = [];
  for (const p of readNdjson<{ id: number; tags: Tags; lon: number; lat: number }>(join(dir, 'pois.ndjson'))) {
    if (p.tags.name || p.tags.wikidata) out.push({ osm: `n${p.id}`, tags: p.tags, lon: p.lon, lat: p.lat, kind: 'node' });
  }
  const ways = readNdjson<{ id: number; tags?: Tags; coords: [number, number][] }>(join(dir, 'ways.ndjson'));
  const wayById = new Map(ways.map((w) => [w.id, w]));
  for (const w of ways) {
    if (!w.tags || !(w.tags.name || w.tags.wikidata) || w.coords.length < 2) continue;
    const c = turf.centroid(turf.multiPoint(w.coords)).geometry.coordinates;
    out.push({ osm: `w${w.id}`, tags: w.tags, lon: c[0], lat: c[1], kind: 'way', rings: [w.coords] });
  }
  for (const r of readNdjson<{ id: number; tags: Tags; members: { type: string; ref: number; role: string }[] }>(join(dir, 'relations.ndjson'))) {
    if (!(r.tags.name || r.tags.wikidata)) continue;
    const rings = r.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => wayById.get(m.ref)?.coords).filter(Boolean) as [number, number][][];
    const pts = rings.flat();
    if (!pts.length) continue;
    const c = turf.centroid(turf.multiPoint(pts)).geometry.coordinates;
    out.push({ osm: `r${r.id}`, tags: r.tags, lon: c[0], lat: c[1], kind: 'relation', rings });
  }
  return out;
}

async function wdEntities(qids: string[]): Promise<Map<string, WdItem>> {
  const out = new Map<string, WdItem>();
  for (let i = 0; i < qids.length; i += 50) {
    const batch = qids.slice(i, i + 50);
    const j = await getJsonCached(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${batch.join('|')}&props=labels|claims|descriptions&languages=en|bn&format=json`);
    for (const [qid, e] of Object.entries<any>(j.entities ?? {})) {
      const c = e.claims?.P625?.[0]?.mainsnak?.datavalue?.value;
      out.set(qid, { qid, en: e.labels?.en?.value, bn: e.labels?.bn?.value, lon: c?.longitude, lat: c?.latitude, desc: e.descriptions?.en?.value });
    }
  }
  return out;
}

async function wdSearch(text: string): Promise<string[]> {
  const j = await getJsonCached(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(text)}&language=en&format=json&limit=10`);
  await sleep(100);
  return (j.search ?? []).map((s: any) => s.id);
}

const meters = 'meters' as const;
const distM = (a: { lon?: number; lat?: number }, b: { lon?: number; lat?: number }) =>
  a.lon == null || b.lon == null ? null : Math.round(turf.distance([a.lon, a.lat!], [b.lon, b.lat!], { units: meters }));

/** Distance from a Wikidata point to the OSM feature's geometry (0 if inside an area). */
export function geomDistM(o: OsmFeat, w: { lon?: number; lat?: number }): number {
  if (w.lon == null) return Infinity;
  const p: [number, number] = [w.lon, w.lat!];
  if (!o.rings?.length) return distM(o, w)!;
  let best = Infinity;
  for (const ring of o.rings) {
    if (ring.length < 2) continue;
    const closed = ring.length >= 4 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
    if (closed && turf.booleanPointInPolygon(p, turf.polygon([ring]))) return 0;
    best = Math.min(best, turf.pointToLineDistance(p, turf.lineString(ring), { units: meters }));
  }
  return Math.round(best);
}

const STATION_WORDS = /\b(metro station|railway station|train station|bus stop)\b/i;
const isStationLike = (t: Tags) => !!(t.public_transport || t.railway === 'station' || t.railway === 'halt' || t.railway === 'platform' || t.railway === 'subway_entrance' || t.junction);
const normName = (s: string) => s.normalize('NFD').replace(/[‌‍]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export async function landmarks(city: CityConfig) {
  const [bw, bs, be, bn] = city.extractBbox;
  const inBox = (x?: number, y?: number) => x != null && y != null && x >= bw && x <= be && y >= bs && y <= bn;
  const curated: Curated[] = JSON.parse(readFileSync(join(CURATED_DIR, 'landmarks.json'), 'utf8')).landmarks;
  const ids = new Set<string>();
  for (const c of curated) { if (ids.has(c.id)) throw new Error(`duplicate landmark id ${c.id}`); ids.add(c.id); }
  const osm = buildOsmIndex(join(WORK_DIR, 'osm'));
  const osmByRef = new Map(osm.map((f) => [f.osm, f]));
  log(`landmarks: OSM name index ${osm.length} features; resolving ${curated.length} curated landmarks`);

  // ---- Wikidata candidates for each curated landmark ----
  const searchHits = new Map<string, string[]>();
  for (const c of curated) {
    if (c.wikidata) { searchHits.set(c.id, [c.wikidata]); continue; }
    const hits = new Set([...(await wdSearch(c.search ?? c.en)), ...(c.search ? await wdSearch(c.en) : [])]);
    searchHits.set(c.id, [...hits]);
  }
  const allQ = [...new Set([...searchHits.values()].flat().concat(curated.flatMap((c) => (c.check ? [c.check.nearWikidata] : []))))];
  const wd = await wdEntities(allQ);

  const resolution: any[] = [];
  const features: GeoJSON.Feature[] = [];
  for (const c of curated) {
    const tol = c.tolM ?? 300;
    const transport = c.cat === 'transport';
    if (c.hold) {
      resolution.push({ id: c.id, en: c.en, bn: null, cat: c.cat, lon: null, lat: null, osm: null, wikidata: null, distanceM: null, tolM: tol, match: 'held', verified: false, verifiedBy: null, reason: `held: ${c.hold}`, curated: true });
      warn(`landmark ${c.id} (${c.en}) held — ${c.hold}`);
      continue;
    }
    let wdCands = (searchHits.get(c.id) ?? []).map((q) => wd.get(q)).filter((x): x is WdItem => !!x && inBox(x.lon, x.lat));
    // A market or building is not "the metro station named after it".
    if (!transport && !c.wikidata) wdCands = wdCands.filter((w) => !STATION_WORDS.test(`${w.en ?? ''} ${w.desc ?? ''}`));
    const re = c.osmName ? new RegExp(c.osmName, 'i') : new RegExp(c.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    // Also look for OSM features named exactly like the Wikidata candidates (many OSM names are Bangla only).
    const wdLabels = new Set(wdCands.flatMap((w) => [w.en, w.bn]).filter(Boolean).map((s) => normName(s!)));
    let osmCands = c.osm
      ? [osmByRef.get(c.osm)].filter(Boolean) as OsmFeat[]
      : osm.filter((f) => inBox(f.lon, f.lat) && NAME_KEYS.concat('name:bn').some((k) => f.tags[k] && (re.test(f.tags[k]) || wdLabels.has(normName(f.tags[k])))));
    if (!c.osm) {
      // Prefer features that are not roads (a road named "X Road" is not the landmark X) and, unless this
      // is a transport landmark, not stations/stops/junctions.
      const filtered = osmCands.filter((f) => !f.tags.highway && (transport || !isStationLike(f.tags)));
      if (filtered.length) osmCands = filtered;
    }
    // Pick the pair: an OSM feature explicitly tagged with a candidate QID wins; else the closest OSM↔WD pair.
    let best: { o?: OsmFeat; w?: WdItem; d: number | null; how: string } = { d: null, how: 'none' };
    for (const o of osmCands) {
      const w = wdCands.find((x) => x.qid === o.tags.wikidata);
      if (w) { best = { o, w, d: geomDistM(o, w), how: 'osm wikidata tag' }; break; }
    }
    if (!best.o) {
      let bestScore = Infinity;
      for (const o of osmCands) for (const w of wdCands) {
        const d = geomDistM(o, w);
        const score = d + (o.kind === 'node' ? 30 : 0); // prefer the area over a node inside it
        if (score < bestScore) { bestScore = score; best = { o, w, d, how: 'nearest name match' }; }
      }
    }
    if (!best.o && osmCands.length) best = { o: osmCands[0], d: null, how: osmCands.length > 1 ? `osm only (${osmCands.length} name matches, ambiguous)` : 'osm only' };
    if (!best.o && wdCands.length) best = { w: wdCands[0], d: null, how: 'wikidata only' };

    let verified = best.d != null && best.d <= tol;
    let verifiedBy: string | null = verified ? 'osm+wikidata' : null;
    let checkNote = '';
    if (!verified && best.o && c.check) {
      const near = wd.get(c.check.nearWikidata);
      const d = near ? distM(best.o, near) : null;
      if (d != null && d <= c.check.withinM) { verified = true; verifiedBy = 'osm+official-address'; }
      checkNote = `official address "${c.check.address}" (${c.check.source}); OSM point is ${d ?? '?'} m from ${c.check.nearWikidata} (limit ${c.check.withinM} m)`;
    }
    const reason = verifiedBy === 'osm+official-address' ? `OSM matches ${checkNote}` : verified ? `OSM and Wikidata agree (${best.d} m ≤ ${tol} m)`
      : best.d != null ? `OSM and Wikidata disagree by ${best.d} m (> ${tol} m)`
      : !best.o && !best.w ? 'not found in OSM or Wikidata' : !best.o ? 'not found in OSM' : 'no Wikidata item with coordinates';
    const pos = best.o ?? best.w;
    const t = best.o?.tags ?? {};
    const bnName = best.w?.bn ?? names(t).name_bn ?? null;
    const rec = {
      id: c.id, en: c.en, bn: bnName, bnSource: best.w?.bn ? `wikidata ${best.w.qid}` : bnName ? `osm ${best.o!.osm}` : null,
      cat: c.cat, lon: pos?.lon != null ? +pos.lon.toFixed(6) : null, lat: pos?.lat != null ? +pos.lat.toFixed(6) : null,
      coordSource: best.o ? `osm ${best.o.osm}` : best.w ? `wikidata ${best.w.qid}` : null,
      osm: best.o?.osm ?? null, osmName: t.name ?? null, wikidata: best.w?.qid ?? null, wdLabel: best.w?.en ?? null,
      distanceM: best.d, tolM: tol, match: best.how, verified, verifiedBy, reason: checkNote && !verified ? `${reason}; ${checkNote}` : reason, curated: true, aka: c.aka ?? null,
      osmCandidates: osmCands.length, wdCandidates: wdCands.length,
    };
    resolution.push(rec);
    if (rec.lon != null) features.push(turf.point([rec.lon, rec.lat!], rec));
    else warn(`landmark ${c.id} (${c.en}): ${reason} — not placed on the map`);
  }

  // ---- Automatic: OSM features with a wikidata tag ----
  const tagged = osm.filter((f) => f.tags.wikidata && inBox(f.lon, f.lat) && !f.tags.highway && !f.tags.boundary && !f.tags.place);
  const wdAuto = await wdEntities([...new Set(tagged.map((f) => f.tags.wikidata))].filter((q) => /^Q\d+$/.test(q)));
  const curatedOsm = new Set(resolution.map((r) => r.osm).filter(Boolean));
  const curatedQ = new Set(resolution.map((r) => r.wikidata).filter(Boolean));
  let autoCount = 0, autoVerified = 0;
  for (const f of tagged) {
    if (curatedOsm.has(f.osm) || curatedQ.has(f.tags.wikidata)) continue;
    const w = wdAuto.get(f.tags.wikidata);
    const d = w ? geomDistM(f, w) : null;
    const isWater = f.tags.natural === 'water' || f.tags.waterway;
    const tol = isWater || f.kind === 'relation' ? 1500 : 400;
    const verified = d != null && d <= tol;
    const cat = poiCategory(f.tags) ?? (isWater ? 'water' : f.tags.railway === 'station' ? 'transport' : 'other');
    const nm = names(f.tags);
    autoCount++; if (verified) autoVerified++;
    features.push(turf.point([+f.lon.toFixed(6), +f.lat.toFixed(6)], {
      id: f.osm, en: nm.name_en ?? w?.en ?? nm.name, bn: w?.bn ?? nm.name_bn, bnSource: w?.bn ? `wikidata ${w.qid}` : nm.name_bn ? `osm ${f.osm}` : null,
      cat, coordSource: `osm ${f.osm}`, osm: f.osm, wikidata: f.tags.wikidata, distanceM: d, tolM: tol, verified,
      reason: verified ? `OSM and Wikidata agree (${d} m)` : d != null ? `disagree by ${d} m` : 'Wikidata item has no coordinates', curated: false,
    }));
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'landmarks.geojson'), JSON.stringify(turf.featureCollection(features as any)));
  writeFileSync(join(WORK_DIR, 'landmarks-resolution.json'), JSON.stringify(resolution, null, 1));

  // ---- report ----
  const v = resolution.filter((r) => r.verified).length;
  const L: string[] = [];
  L.push('# Landmarks', '', `Generated by \`npm run data\` (step \`landmarks\`) on ${new Date().toISOString().slice(0, 10)}.`, '');
  L.push(`- Curated: **${resolution.length}** landmarks, **${v} verified** (OSM and Wikidata coordinates agree within tolerance), ${resolution.length - v} not verified.`);
  L.push(`- Automatic (OSM features carrying a \`wikidata\` tag, not already curated): ${autoCount}, of which ${autoVerified} verified the same way.`);
  L.push('- Coordinates shown on the map come from OSM (centroid of the matched feature) unless only Wikidata had the place. `verified = false` items are shown with a dashed marker in game and their list entry says why.', '');
  L.push('| # | id | English | বাংলা | cat | lat, lon | OSM | Wikidata | Δ m | ✓ | why |', '|---|---|---|---|---|---|---|---|---|---|---|');
  resolution.forEach((r, i) => L.push(`| ${i + 1} | ${r.id} | ${r.en} | ${r.bn ?? '—'} | ${r.cat} | ${r.lat ?? '—'}, ${r.lon ?? '—'} | ${r.osm ? `[${r.osm}](https://www.openstreetmap.org/${({ n: 'node', w: 'way', r: 'relation' } as any)[r.osm[0]]}/${r.osm.slice(1)})` : '—'} | ${r.wikidata ? `[${r.wikidata}](https://www.wikidata.org/wiki/${r.wikidata})` : '—'} | ${r.distanceM ?? '—'} | ${r.verified ? '✅' : '❌'} | ${r.reason}; ${r.match} |`));
  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(join(REPORTS_DIR, 'landmarks.md'), L.join('\n'));
  log(`landmarks: curated ${v}/${resolution.length} verified; auto ${autoVerified}/${autoCount} verified`);
}
