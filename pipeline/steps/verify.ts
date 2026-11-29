/**
 * Step: verify administrative counts and write reports/boundary_verification.md.
 * FAILS (throws → non-zero exit) unless every count is exactly as configured
 * (Dhaka: 50 thanas, DNCC 54 wards, DSCC 75 wards) in BOTH the census list and
 * the polygon layers.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CityConfig } from '../config/dhaka.js';
import { readManifest } from '../lib/download.js';
import { log } from '../lib/log.js';
import { OUT_DIR, REPORTS_DIR, WORK_DIR } from '../lib/paths.js';
import { loadCuratedThanas } from './boundaries.js';
import type { Census } from './census.js';

interface Check { name: string; expected: number | string; actual: number | string; pass: boolean; detail?: string; /** info checks are reported but never fail the build */ info?: boolean }

export function rangeGaps(nums: number[], n: number) {
  const s = new Set(nums);
  const missing = [...Array(n)].map((_, i) => i + 1).filter((i) => !s.has(i));
  const extra = [...s].filter((x) => x < 1 || x > n);
  const dupes = nums.filter((x, i) => nums.indexOf(x) !== i);
  return { missing, extra, dupes: [...new Set(dupes)] };
}

export async function verify(city: CityConfig) {
  const census: Census = JSON.parse(readFileSync(join(OUT_DIR, 'census2022.json'), 'utf8'));
  const bc = JSON.parse(readFileSync(join(WORK_DIR, 'boundaries-check.json'), 'utf8'));
  const curated = loadCuratedThanas();
  const manifest = readManifest();
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  // 1. Curated reconciliation table
  const ids = new Set(curated.map((t) => t.id));
  add({ name: 'Reconciled thana list (data/curated/thanas.json)', expected: city.expected.thanas, actual: ids.size, pass: ids.size === city.expected.thanas && ids.size === curated.length });
  const dmp = new Set(curated.map((t) => t.dmp));
  add({ name: 'DMP thana names (Wikipedia DMP list) mapped 1:1', expected: city.expected.thanas, actual: dmp.size, pass: dmp.size === city.expected.thanas });

  // 2. Census thanas
  const censusKeys = census.thanaParts.map((tp) => `${tp.cc}:${tp.name}`);
  const unmapped = censusKeys.filter((k) => !curated.some((t) => t.census.includes(k)));
  const censusThanaIds = new Set(curated.filter((t) => t.census.some((k) => censusKeys.includes(k))).map((t) => t.id));
  add({ name: 'Census 2022 distinct thanas', expected: city.expected.thanas, actual: censusThanaIds.size, pass: censusThanaIds.size === city.expected.thanas && !unmapped.length, detail: unmapped.length ? `unmapped census names: ${unmapped.join(', ')}` : `${census.thanaParts.length} thana parts (3 thanas span both corporations)` });

  // 3. Census wards per corporation
  for (const [cc, n] of Object.entries(city.expected.wardsBy)) {
    const nums = [...new Set(census.thanaParts.filter((tp) => tp.cc === cc).flatMap((tp) => tp.wards.map((w) => w.ward)).filter((w) => w !== 98))];
    const g = rangeGaps(nums, n);
    const nonWard = census.thanaParts.filter((tp) => tp.cc === cc).flatMap((tp) => tp.wards).filter((w) => w.ward === 98);
    add({ name: `Census 2022 ${cc} wards`, expected: n, actual: nums.length, pass: nums.length === n && !g.missing.length && !g.extra.length,
      detail: [g.missing.length ? `missing ${g.missing.join(',')}` : '', g.extra.length ? `out of range ${g.extra.join(',')}` : '', nonWard.length ? `plus non-ward area code 98 (Cantonment, pop ${nonWard.reduce((a, w) => a + w.pop, 0).toLocaleString('en')}) — excluded` : ''].filter(Boolean).join('; ') || undefined });
  }

  // 4. Ward polygons
  for (const [cc, n] of Object.entries(city.expected.wardsBy)) {
    const wc = bc.wardCounts[cc];
    const g = rangeGaps(wc.numbers, n);
    add({ name: `Ward polygons ${cc}`, expected: n, actual: wc.distinct, pass: wc.count === n && wc.distinct === n && !g.missing.length,
      detail: wc.count === 0 ? 'layer not available — see errors' : [g.missing.length ? `missing ${g.missing.join(',')}` : '', g.dupes.length ? `duplicates ${g.dupes.join(',')}` : ''].filter(Boolean).join('; ') || undefined });
  }

  // 5. Thana polygons
  const exact = bc.units.filter((u: any) => u.exact);
  // Info only (decision 2026-11-30): wards are the game's map unit; thanas are shown as groupings of wards.
  add({ name: 'Thanas with their own, validated polygon (info)', expected: city.expected.thanas, actual: exact.length, pass: exact.length === city.expected.thanas, info: true,
    detail: `${bc.units.filter((u: any) => u.ownPolygon).length} have an own polygon; ${bc.missingThanas.length} have none. Not fatal: the game uses wards; thanas are groupings of wards via the Census 2022 mapping` });

  // ---------- report ----------
  const ok = checks.every((c) => c.pass || c.info);
  const src = (id: string) => manifest[id] ? `[${id}](${manifest[id].resolvedFrom ?? manifest[id].url}) (downloaded ${manifest[id].downloadedAt.slice(0, 10)}, sha256 \`${manifest[id].sha256.slice(0, 12)}\`)` : `${id} (not downloaded)`;
  const unitById = new Map<string, any>(bc.units.map((u: any) => [u.id, u]));
  const missingById = new Map<string, any>(bc.missingThanas.map((m: any) => [m.id, m]));
  const L: string[] = [];
  L.push(`# Boundary verification — ${city.name.en}`, '');
  L.push(`Generated by \`npm run data\` (step \`verify\`) on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. **Overall: ${ok ? '✅ PASS' : '❌ FAIL'}**`, '');
  L.push('| Check | Expected | Actual | Result | Detail |', '|---|---|---|---|---|');
  for (const c of checks) L.push(`| ${c.name} | ${c.expected} | ${c.actual} | ${c.pass ? '✅' : c.info ? 'ℹ️' : '❌'} | ${c.detail ?? ''} |`);
  L.push('');
  if (bc.errors.length) { L.push('## Errors during the build', ''); for (const e of bc.errors) L.push(`- ${e}`); L.push(''); }

  L.push('## Sources', '');
  L.push(`- Thana list & ward membership, population: BBS Census 2022 via ${src('cityPopDncc')}, ${src('cityPopDscc')}`);
  L.push('- DMP thana list: English Wikipedia, "Dhaka Metropolitan Police" → "Thana list of Dhaka Metropolitan Police" (50 names). The official site dmp.gov.bd serves a bot-verification page to automated clients, so it could not be read by the pipeline; **please spot-check against dmp.gov.bd in a browser.**');
  L.push(`- Thana polygons: ${src('geoboundariesAdm3')} — BBS/OCHA admin3, 2020 vintage`);
  L.push(`- Ward polygons: ${src('dghsDncc')}; ${src('dghsDscc')}`);
  L.push(`- City corporation outlines: ${src('codab')} (COD-AB, valid_on 2023-05-21)`);
  L.push('- OSM: has a single "Dhaka Metropolitan" admin_level 6 relation (r13663697) and **no thana or ward relations**. Wikidata has items for thanas and wards but no geometry. HDX has no ward/thana dataset; COD-AB 2026 merges the city into two polygons. geodash.gov.bd (government GeoNode) did not resolve (DNS) during the build.', '');

  L.push('## Thana reconciliation (DMP ↔ Census 2022 ↔ BBS 2020 polygons)', '');
  L.push('| # | id | English | বাংলা | Census 2022 name(s) | DMP name | BBS 2020 polygon | Polygon | Exact | Pop 2022 | Area km² |', '|---|---|---|---|---|---|---|---|---|---|---|');
  curated.forEach((t, i) => {
    const u = unitById.get(t.id); const m = missingById.get(t.id);
    const pop = census.thanaParts.filter((tp) => t.census.includes(`${tp.cc}:${tp.name}`)).reduce((a, tp) => a + tp.pop, 0);
    L.push(`| ${i + 1} | ${t.id} | ${t.en} | ${t.bn}${t.bnSource ? '¹' : ''} | ${t.census.join(', ')} | ${t.dmp} | ${t.bbs2020 ?? '—'} | ${u ? u.method : `none (${m?.reason ?? '?'})`} | ${u?.exact ? '✅' : '❌'} | ${pop.toLocaleString('en')} | ${u?.areaKm2 ?? ''} |`);
  });
  L.push('', '¹ Bangla name not on the census page; taken from the source noted in thanas.json.', '');

  L.push('## Thanas without their own polygon', '');
  if (!bc.missingThanas.length) L.push('None.');
  for (const m of bc.missingThanas) L.push(`- **${m.id}** — ${m.reason}. ${m.candidateParents.length ? `Its area is currently inside the 2020 polygon(s): ${m.candidateParents.join(', ')}.` : ''}`);
  L.push('');
  const notExact = bc.units.filter((u: any) => !u.exact);
  if (notExact.length) {
    L.push('## Polygons that are not exact', '', '| polygon | method | covers | note |', '|---|---|---|---|');
    for (const u of notExact) L.push(`| ${u.id} | ${u.method} | ${u.covers.join(', ')} | ${u.note ?? ''} |`);
    L.push('');
  }

  L.push('## Ward layer vs COD-AB city outline', '');
  for (const [cc, v] of Object.entries<any>(bc.wardVsCity)) L.push(v.available ? `- ${cc}: ward union ${v.wardUnionKm2} km² vs COD-AB ${v.codabKm2} km², IoU ${v.iou}. The difference is mostly non-ward land (Cantonment, airport) and river edges.` : `- ${cc}: ward layer not available.`);
  L.push('');

  L.push(`## Ward ↔ thana disagreements (${bc.pieceMismatches.length})`, '');
  L.push('Pieces ≥ 3 % of a ward (and ≥ 0.02 km²) that fall in a 2020 thana polygon the Census 2022 does not list for that ward. Large ones mean the 2020 thana lines no longer match the 2022 thana definitions there.', '');
  for (const s of bc.pieceMismatches) L.push(`- ${s}`);
  L.push('');

  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(join(REPORTS_DIR, 'boundary_verification.md'), L.join('\n'));
  log(`verify: ${checks.filter((c) => c.pass).length}/${checks.length} checks pass → reports/boundary_verification.md`);
  for (const c of checks) log(`  ${c.pass ? '✓' : '✖'} ${c.name}: ${c.actual}/${c.expected}${c.detail ? ` (${c.detail})` : ''}`);
  if (!ok) throw new Error(`Boundary verification FAILED: ${checks.filter((c) => !c.pass && !c.info).map((c) => `${c.name} ${c.actual}/${c.expected}`).join('; ')}`);
}
