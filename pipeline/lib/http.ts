import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_DIR } from './paths.js';

const CACHE = join(RAW_DIR, 'cache');
const UA = 'goli-data-pipeline/0.1 (open-source game data build; contact via repository)';
export const refreshCache = process.argv.includes('--refresh');
/** Polite pacing for public APIs (Wikidata asks bots to stay well under 1 req/s burst). */
const minGapMs = 700;
let lastCall = 0;

/** GET JSON with an on-disk cache (data/raw/cache), so re-runs are offline and reproducible. */
export async function getJsonCached<T = any>(url: string, init: RequestInit = {}): Promise<T> {
  mkdirSync(CACHE, { recursive: true });
  const key = createHash('sha1').update(url + (init.body ? String(init.body) : '')).digest('hex');
  const file = join(CACHE, key + '.json');
  if (existsSync(file) && !refreshCache) return JSON.parse(readFileSync(file, 'utf8')).body;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await sleep(minGapMs - (Date.now() - lastCall));
      lastCall = Date.now();
      const res = await fetch(url, { ...init, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers ?? {}) }, signal: AbortSignal.timeout(120_000) });
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep((Number.isFinite(ra) && ra > 0 ? ra : 10 * attempt) * 1000);
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const body = await res.json();
      writeFileSync(file, JSON.stringify({ url, fetchedAt: new Date().toISOString(), body }));
      return body as T;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  throw new Error(`GET failed after retries: ${url}: ${(lastErr as Error)?.message}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
