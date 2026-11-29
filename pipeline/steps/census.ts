/**
 * Step: Census 2022 population per thana and ward (BBS), parsed from the
 * citypopulation.de mirror pages (which cite BBS). Produces
 * data/out/census2022.json — the authoritative thana list and the
 * thana ↔ ward mapping (including wards split between thanas, "part").
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CityConfig } from '../config/dhaka.js';
import { fetchSource } from '../lib/download.js';
import { log, warn } from '../lib/log.js';
import { OUT_DIR } from '../lib/paths.js';

export interface CensusWardPart {
  cc: 'DNCC' | 'DSCC';
  ward: number;          // ward number within the city corporation; 98 = DNCC cantonment (non-ward area)
  part: boolean;         // ward is split between thanas
  pop: number;
  geocode: string;       // BBS geocode as used by citypopulation.de
  wikidata?: string;
}
export interface CensusThanaPart {
  cc: 'DNCC' | 'DSCC';
  name: string;
  nameBn?: string;
  geocode: string;
  pop: number;
  wikidata?: string;
  wards: CensusWardPart[];
}
export interface Census {
  source: string;
  censusDate: string;
  totals: Record<string, number>;
  thanaParts: CensusThanaPart[];
}

const num = (s: string) => Number(s.replace(/,/g, ''));
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();

export function parseCityPopulation(html: string, cc: 'DNCC' | 'DSCC'): { total: number; date: string; thanas: CensusThanaPart[] } {
  const date = (html.match(/popDate = 'C ([\d-]+)'/) || [])[1] ?? 'unknown';
  const total = num((html.match(/([\d,]+) Population \[2022\]/) || html.match(/rpop">([\d,]+)<\/td><td class="sc"><\/td>/) || [])[1] ?? 'NaN');
  const thanas: CensusThanaPart[] = [];
  const re = /<tr( class="rname")? itemscope[^>]*onclick="javascript:sym\('(\d+)'\)">([\s\S]*?)<\/tr>/g;
  let cur: CensusThanaPart | null = null;
  for (const m of html.matchAll(re)) {
    const [, isThana, code, body] = m;
    const names = [...body.matchAll(/itemprop="name">([^<]*)</g)].map((x) => decode(x[1]));
    const status = (body.match(/rstatus">([^<]*)/) || [])[1];
    const pop = num((body.match(/rpop">([^<]*)/) || [])[1] ?? 'NaN');
    const wd = (body.match(/data-wd="([^"]*)"/) || [])[1];
    if (isThana) {
      cur = { cc, name: names[0], nameBn: names[1]?.replace(/ থানা$/, ''), geocode: code, pop, wikidata: wd, wards: [] };
      thanas.push(cur);
    } else if (status === 'Ward') {
      if (!cur) throw new Error(`ward row before any thana: ${code}`);
      const wm = names[0].match(/No\. (\d+)/);
      if (!wm) throw new Error(`cannot parse ward number from "${names[0]}"`);
      cur.wards.push({ cc, ward: Number(wm[1]), part: /\(Part\)/.test(names[0]), pop, geocode: code, wikidata: wd });
    } else {
      warn(`census ${cc}: unexpected row ${code} ${names.join('/')} status=${status}`);
    }
  }
  return { total, date, thanas };
}

export async function census(city: CityConfig): Promise<Census> {
  const parts: CensusThanaPart[] = [];
  const totals: Record<string, number> = {};
  let date = '';
  for (const [id, cc] of [['cityPopDncc', 'DNCC'], ['cityPopDscc', 'DSCC']] as const) {
    const html = readFileSync(await fetchSource(id, city.sources[id]), 'utf8');
    const r = parseCityPopulation(html, cc);
    totals[cc] = r.total;
    date = r.date;
    // Internal consistency: thana = Σ its ward parts; city = Σ thanas.
    for (const t of r.thanas) {
      const s = t.wards.reduce((a, w) => a + w.pop, 0);
      if (s !== t.pop) warn(`census ${cc} ${t.name}: thana pop ${t.pop} ≠ Σ ward parts ${s}`);
    }
    const sum = r.thanas.reduce((a, t) => a + t.pop, 0);
    if (sum !== r.total) warn(`census ${cc}: total ${r.total} ≠ Σ thanas ${sum}`);
    parts.push(...r.thanas);
    log(`census ${cc}: ${r.thanas.length} thana parts, total ${r.total}`);
  }
  const out: Census = {
    source: 'Bangladesh Bureau of Statistics, Population and Housing Census 2022 (via citypopulation.de)',
    censusDate: date,
    totals,
    thanaParts: parts,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, 'census2022.json'), JSON.stringify(out, null, 1));
  return out;
}
