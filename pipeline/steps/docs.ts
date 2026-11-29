/**
 * Step: regenerate the source table in DATA_SOURCES.md from data/raw/manifest.json
 * (between the GENERATED markers) so URLs, dates and hashes never drift.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CityConfig } from '../config/dhaka.js';
import { readManifest } from '../lib/download.js';
import { log } from '../lib/log.js';
import { ROOT } from '../lib/paths.js';

const BEGIN = '<!-- BEGIN GENERATED: npm run data -->';
const END = '<!-- END GENERATED -->';

export async function docs(city: CityConfig) {
  const m = readManifest();
  const L = [BEGIN, '', '| id | URL (as fetched) | downloaded (UTC) | bytes | sha256 (first 12) | licence | used for |', '|---|---|---|---|---|---|---|'];
  for (const id of Object.keys(city.sources)) {
    const e = m[id];
    const src = city.sources[id];
    if (!e) { L.push(`| ${id} | ${src.url} | **not downloaded** | | | ${src.licence} | ${src.usedFor} |`); continue; }
    const via = e.resolvedFrom && e.resolvedFrom !== e.url ? ` (via ${e.resolvedFrom})` : '';
    L.push(`| ${id} | ${e.url}${via} | ${e.downloadedAt.slice(0, 16).replace('T', ' ')} | ${e.bytes.toLocaleString('en')} | \`${e.sha256.slice(0, 12)}\` | ${e.licence} | ${e.usedFor} |`);
  }
  L.push('', END);
  const path = join(ROOT, 'DATA_SOURCES.md');
  if (!existsSync(path)) throw new Error('DATA_SOURCES.md missing');
  const doc = readFileSync(path, 'utf8');
  const i = doc.indexOf(BEGIN), j = doc.indexOf(END);
  if (i < 0 || j < 0) throw new Error('DATA_SOURCES.md lacks GENERATED markers');
  writeFileSync(path, doc.slice(0, i) + L.join('\n') + doc.slice(j + END.length));
  log(`docs: DATA_SOURCES.md table updated (${Object.keys(city.sources).length} sources)`);
}
