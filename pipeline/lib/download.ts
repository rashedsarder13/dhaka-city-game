import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Agent, fetch as ufetch } from 'undici';
import type { SourceDef } from '../config/dhaka.js';
import { rootCertificates } from 'node:tls';
import { ROOT, RAW_DIR } from './paths.js';
import { log } from './log.js';

export interface ManifestEntry {
  id: string;
  url: string;
  file: string;
  downloadedAt: string; // ISO
  bytes: number;
  sha256: string;
  lastModified?: string; // server header, if any
  /** URL the bytes actually came from (differs from url when a fallback was used). */
  resolvedFrom?: string;
  licence: string;
  attribution: string;
  usedFor: string;
}

const MANIFEST = join(RAW_DIR, 'manifest.json');
/** Some sources (Wayback, gov.bd) are slow to accept connections; undici's default 10 s is too short. */
const agent = new Agent({ connect: { timeout: 60_000 }, headersTimeout: 120_000, bodyTimeout: 300_000 });

export function readManifest(): Record<string, ManifestEntry> {
  return existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : {};
}

function writeManifest(m: Record<string, ManifestEntry>) {
  mkdirSync(RAW_DIR, { recursive: true });
  writeFileSync(MANIFEST, JSON.stringify(m, null, 2));
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

/**
 * Download a source once into data/raw/<id>/<file>. Re-downloads only with
 * `refresh`. Every download is recorded in data/raw/manifest.json.
 */
export async function fetchSource(id: string, src: SourceDef, refresh = process.argv.includes('--refresh')): Promise<string> {
  const path = join(RAW_DIR, id, src.file);
  const manifest = readManifest();
  if (existsSync(path) && !refresh) {
    if (!manifest[id]) {
      // File placed manually or by an earlier run without a manifest — record it.
      manifest[id] = {
        id, url: src.url, file: src.file,
        downloadedAt: statSync(path).mtime.toISOString(),
        bytes: statSync(path).size, sha256: await sha256File(path),
        licence: src.licence, attribution: src.attribution, usedFor: src.usedFor,
      };
      writeManifest(manifest);
    }
    return path;
  }
  mkdirSync(dirname(path), { recursive: true });
  let res: Awaited<ReturnType<typeof ufetch>> | null = null;
  let usedUrl = '';
  const errors: string[] = [];
  outer: for (const u of [src.url, ...(src.fallbackUrls ?? [])]) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      log(`download ${id}: ${u}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
      try {
        const dispatcher = src.extraCa
          ? new Agent({ connect: { timeout: 60_000, ca: [...rootCertificates, readFileSync(join(ROOT, 'pipeline', 'certs', src.extraCa), 'utf8')] } })
          : agent;
        const r = await ufetch(u, { headers: src.headers, redirect: 'follow', dispatcher, signal: AbortSignal.timeout(600_000) });
        if (r.ok && r.body) { res = r; usedUrl = u; break outer; }
        errors.push(`HTTP ${r.status} ${u}`);
        if (r.status < 500) break; // 4xx: retrying will not help
      } catch (e) {
        const cause = (e as any).cause;
        errors.push(`${(e as Error).message}${cause ? ` (${cause.code ?? cause.message})` : ''} ${u}`);
      }
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  if (!res) throw new Error(`Download failed for ${id}: ${errors.join('; ')}`);
  if (usedUrl !== src.url) log(`  ⚠ primary URL failed (${errors.join('; ')}); used fallback ${usedUrl}`);
  await pipeline(Readable.fromWeb(res.body as any), createWriteStream(path + '.part'));
  renameSync(path + '.part', path);
  manifest[id] = {
    id, url: src.url, file: src.file,
    downloadedAt: new Date().toISOString(),
    bytes: statSync(path).size, sha256: await sha256File(path),
    lastModified: res.headers.get('last-modified') ?? undefined,
    resolvedFrom: usedUrl,
    licence: src.licence, attribution: src.attribution, usedFor: src.usedFor,
  };
  writeManifest(manifest);
  log(`  → ${manifest[id].bytes} bytes, sha256 ${manifest[id].sha256.slice(0, 12)}…`);
  return path;
}
