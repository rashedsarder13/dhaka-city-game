/**
 * Step: Metro Rail (MRT Line 6).
 * Station list + order: DMTCL official page. Geometry: OSM (route relations,
 * station nodes, subway entrances). Operating status: data/curated/metro.json
 * (dated, cited). Every DMTCL station must match an OSM station or the step
 * reports it — never silently dropped.
 * Outputs: data/out/metro.geojson, reports/metro.md
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as turf from '@turf/turf';
import type { CityConfig } from '../config/dhaka.js';
import { fetchSource } from '../lib/download.js';
import { log, warn } from '../lib/log.js';
import { CURATED_DIR, OUT_DIR, REPORTS_DIR, WORK_DIR } from '../lib/paths.js';
import { readNdjson } from './osm-features.js';

type Tags = Record<string, string>;
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const bnToInt = (s: string) => Number([...s].map((ch) => BN_DIGITS.indexOf(ch)).join(''));
/** Bangla nukta letters (ড় ঢ় য়) exist precomposed and decomposed; compare in NFD without joiners. */
export const normBn = (s: string) => s.normalize('NFD').replace(/[‌‍]/g, '').replace(/[\s\-–]+/g, '').trim();
const norm = normBn;

/** Parse the DMTCL station table: rows of (Bangla serial, Bangla name). */
export function parseDmtclStations(html: string): { seq: number; bn: string }[] {
  const text = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<td[^>]*>/g, '\t').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
  const out: { seq: number; bn: string }[] = [];
  for (const m of text.matchAll(/\t\s*([০-৯]{2})\s*\t\s*([^\t]+?)\s*(?=\t|$)/g)) {
    const bn = m[2].replace(/\s+/g, ' ').trim();
    if (!bn || /ক্রম|স্টেশনের নাম/.test(bn)) continue;
    out.push({ seq: bnToInt(m[1]), bn });
  }
  return out.sort((a, b) => a.seq - b.seq);
}

export async function metro(city: CityConfig) {
  const cur = JSON.parse(readFileSync(join(CURATED_DIR, 'metro.json'), 'utf8'));
  const html = readFileSync(await fetchSource('dmtclStations', city.sources.dmtclStations), 'utf8');
  const official = parseDmtclStations(html);
  if (official.length < 10) throw new Error(`DMTCL station table parse found only ${official.length} stations — page layout changed?`);

  const dir = join(WORK_DIR, 'osm');
  const pois = readNdjson<{ id: number; tags: Tags; lon: number; lat: number }>(join(dir, 'pois.ndjson'));
  const rels = readNdjson<{ id: number; tags: Tags; members: { type: string; ref: number; role: string }[] }>(join(dir, 'relations.ndjson'));
  const ways = readNdjson<{ id: number; tags?: Tags; coords: [number, number][] }>(join(dir, 'ways.ndjson'));
  const wayById = new Map(ways.map((w) => [w.id, w]));

  const osmStations = pois.filter((p) => (p.tags.railway === 'station' || p.tags.railway === 'proposed' || p.tags.railway === 'construction') && (p.tags.station === 'subway' || p.tags.proposed === 'subway' || p.tags.construction === 'subway' || p.tags.subway === 'yes'));
  const entrances = pois.filter((p) => p.tags.railway === 'subway_entrance');
  const routes = rels.filter((r) => r.tags.type === 'route' && r.tags.route === 'subway');

  const features: GeoJSON.Feature[] = [];
  const rows: any[] = [];
  for (const s of official) {
    const keys = [s.bn, ...(cur.aliases[s.bn] ?? [])].map(norm);
    const o = osmStations.find((p) => keys.includes(norm(p.tags.name ?? '')) || keys.includes(norm(p.tags['name:bn'] ?? '')));
    const notOp = cur.status.notOperating[s.bn];
    const status = notOp ? 'not_operating' : 'operating';
    const ents = o ? entrances.filter((e) => turf.distance([e.lon, e.lat], [o.lon, o.lat], { units: 'meters' }) < 250) : [];
    const row = {
      id: `mrt6-${String(s.seq).padStart(2, '0')}`, seq: s.seq, bn: s.bn, en: o?.tags['name:en'] ?? null,
      osm: o ? `n${o.id}` : null, osmRailway: o?.tags.railway ?? null, lon: o?.lon ?? null, lat: o?.lat ?? null,
      status, statusNote: notOp ?? null, entrancesMapped: ents.length,
      // Fast-travel node: station centre unless OSM maps entrances (then each entrance is a node).
      fastTravel: status === 'operating',
    };
    rows.push(row);
    if (!o) { warn(`metro: DMTCL station ${s.seq} "${s.bn}" has no matching OSM station node`); continue; }
    features.push(turf.point([+o.lon.toFixed(6), +o.lat.toFixed(6)], { kind: 'station', ...row, source: 'DMTCL list + OSM position' }));
    for (const e of ents) features.push(turf.point([+e.lon.toFixed(6), +e.lat.toFixed(6)], { kind: 'entrance', station: row.id, osm: `n${e.id}`, ref: e.tags.ref ?? null, name: e.tags.name ?? null, source: 'OSM' }));
  }
  const extraOsm = osmStations.filter((p) => !rows.some((r) => r.osm === `n${p.id}`));
  for (const p of extraOsm) warn(`metro: OSM station n${p.id} "${p.tags.name}" (${p.tags.railway}) is not in the DMTCL list`);

  // Line geometry from the first route relation (both directions share track geometry).
  const route = routes[0];
  if (route) {
    const lines = route.members.filter((m) => m.type === 'way' && (m.role === '' || m.role === 'route')).map((m) => wayById.get(m.ref)?.coords).filter(Boolean) as [number, number][][];
    const missing = route.members.filter((m) => m.type === 'way' && (m.role === '' || m.role === 'route') && !wayById.has(m.ref)).length;
    if (missing) warn(`metro: ${missing} route member ways missing from extract`);
    features.push(turf.multiLineString(lines, { kind: 'line', id: 'mrt6', osm: `r${route.id}`, en: cur.line.en, bn: cur.line.bn, from: route.tags.from, to: route.tags.to, status: 'operating', source: 'OSM route relation' }));
  } else warn('metro: no OSM route=subway relation found');

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'metro.geojson'), JSON.stringify(turf.featureCollection(features as any)));

  const op = rows.filter((r) => r.status === 'operating');
  const L: string[] = [];
  L.push('# Metro Rail — MRT Line 6', '');
  L.push(`Status checked on **${cur.status.checkedOn}**. Operating section: **${cur.status.operatingFrom} → ${cur.status.operatingTo}** (${op.length} stations). Re-check this when refreshing data.`, '');
  L.push('Sources:'); for (const s of cur.status.sources) L.push(`- ${s.what} — ${s.url} (${s.date})`);
  L.push('', `- DMTCL lists ${official.length} stations; OSM matched ${rows.filter((r) => r.osm).length}. OSM station nodes not in the DMTCL list: ${extraOsm.length ? extraOsm.map((p) => `n${p.id} ${p.tags.name}`).join(', ') : 'none'}.`);
  L.push(`- OSM route relations: ${routes.map((r) => `r${r.id} (${r.tags.from} → ${r.tags.to})`).join(', ') || 'none'}.`);
  L.push(`- Station entrances mapped in OSM: ${entrances.length} in total. Where a station has none, the game uses the station node itself as the entrance/fast-travel point and labels it "station (entrance not mapped)".`, '');
  L.push('| # | বাংলা (DMTCL) | English (OSM) | OSM node | status | entrances in OSM | fast travel |', '|---|---|---|---|---|---|---|');
  for (const r of rows) L.push(`| ${r.seq} | ${r.bn} | ${r.en ?? '—'} | ${r.osm ? `[${r.osm}](https://www.openstreetmap.org/node/${r.osm.slice(1)}) (${r.osmRailway})` : '❌ not found'} | ${r.status === 'operating' ? '🟢 operating' : `🔴 ${r.statusNote}`} | ${r.entrancesMapped} | ${r.fastTravel ? 'yes' : 'no'} |`);
  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(join(REPORTS_DIR, 'metro.md'), L.join('\n'));
  log(`metro: ${official.length} DMTCL stations, ${rows.filter((r) => r.osm).length} matched in OSM, ${op.length} operating, ${entrances.length} entrances mapped`);
}
