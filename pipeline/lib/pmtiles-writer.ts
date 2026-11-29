/**
 * Minimal PMTiles v3 writer (spec: https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md).
 * Tiles are stored gzip-compressed MVT; directories are gzip-compressed; leaf
 * directories are used when the root would not fit the 16 KiB initial fetch.
 * Verified by reading archives back with the official `pmtiles` reader (tests).
 */
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { zxyToTileId } from 'pmtiles';

interface Entry { tileId: number; offset: number; length: number; runLength: number }

function writeVarint(out: number[], v: number) {
  // Numbers here stay < 2^53; use arithmetic instead of bit ops to go beyond 2^31.
  while (v >= 0x80) { out.push((v % 0x80) | 0x80); v = Math.floor(v / 0x80); }
  out.push(v);
}

function serializeDirectory(entries: Entry[]): Uint8Array {
  const out: number[] = [];
  writeVarint(out, entries.length);
  let last = 0;
  for (const e of entries) { writeVarint(out, e.tileId - last); last = e.tileId; }
  for (const e of entries) writeVarint(out, e.runLength);
  for (const e of entries) writeVarint(out, e.length);
  entries.forEach((e, i) => {
    if (i > 0 && e.offset === entries[i - 1].offset + entries[i - 1].length) writeVarint(out, 0);
    else writeVarint(out, e.offset + 1);
  });
  return gzipSync(Uint8Array.from(out));
}

function buildDirectories(entries: Entry[]): { root: Uint8Array; leaves: Uint8Array } {
  const ROOT_BUDGET = 16384 - 127;
  const root = serializeDirectory(entries);
  if (root.length <= ROOT_BUDGET) return { root, leaves: new Uint8Array(0) };
  for (let leafSize = 4096; ; leafSize *= 2) {
    const rootEntries: Entry[] = [];
    const leafParts: Uint8Array[] = [];
    let off = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const leaf = serializeDirectory(entries.slice(i, i + leafSize));
      rootEntries.push({ tileId: entries[i].tileId, offset: off, length: leaf.length, runLength: 0 });
      leafParts.push(leaf);
      off += leaf.length;
    }
    const r = serializeDirectory(rootEntries);
    if (r.length <= ROOT_BUDGET) return { root: r, leaves: Buffer.concat(leafParts) };
  }
}

export interface PmtilesInput {
  tiles: Map<string, Uint8Array>; // key "z/x/y" → raw (uncompressed) MVT bytes
  minZoom: number; maxZoom: number;
  bounds: [number, number, number, number];
  center: [number, number, number]; // lon, lat, zoom
  metadata: Record<string, unknown>;
}

export function writePmtiles(inp: PmtilesInput): Buffer {
  // Sort by tile id, de-duplicate identical tiles (common for empty water/land tiles).
  const items = [...inp.tiles.entries()].map(([k, data]) => {
    const [z, x, y] = k.split('/').map(Number);
    return { id: zxyToTileId(z, x, y), data };
  }).sort((a, b) => a.id - b.id);
  const byHash = new Map<string, { offset: number; length: number }>();
  const dataParts: Uint8Array[] = [];
  let dataLen = 0;
  const entries: Entry[] = [];
  for (const it of items) {
    const gz = gzipSync(it.data);
    const h = createHash('sha1').update(gz).digest('hex');
    let loc = byHash.get(h);
    if (!loc) { loc = { offset: dataLen, length: gz.length }; byHash.set(h, loc); dataParts.push(gz); dataLen += gz.length; }
    const prev = entries[entries.length - 1];
    if (prev && prev.offset === loc.offset && prev.tileId + prev.runLength === it.id) prev.runLength++;
    else entries.push({ tileId: it.id, offset: loc.offset, length: loc.length, runLength: 1 });
  }
  const { root, leaves } = buildDirectories(entries);
  const meta = gzipSync(Buffer.from(JSON.stringify(inp.metadata)));
  const rootOff = 127, metaOff = rootOff + root.length, leafOff = metaOff + meta.length, dataOff = leafOff + leaves.length;

  const h = Buffer.alloc(127);
  h.write('PMTiles', 0, 'ascii'); h.writeUInt8(3, 7);
  const u64 = (pos: number, v: number) => h.writeBigUInt64LE(BigInt(v), pos);
  u64(8, rootOff); u64(16, root.length); u64(24, metaOff); u64(32, meta.length);
  u64(40, leafOff); u64(48, leaves.length); u64(56, dataOff); u64(64, dataLen);
  u64(72, items.length); u64(80, entries.length); u64(88, byHash.size);
  h.writeUInt8(1, 96); // clustered
  h.writeUInt8(2, 97); // internal compression: gzip
  h.writeUInt8(2, 98); // tile compression: gzip
  h.writeUInt8(1, 99); // tile type: mvt
  h.writeUInt8(inp.minZoom, 100); h.writeUInt8(inp.maxZoom, 101);
  const e7 = (v: number) => Math.round(v * 1e7);
  h.writeInt32LE(e7(inp.bounds[0]), 102); h.writeInt32LE(e7(inp.bounds[1]), 106);
  h.writeInt32LE(e7(inp.bounds[2]), 110); h.writeInt32LE(e7(inp.bounds[3]), 114);
  h.writeUInt8(inp.center[2], 118); h.writeInt32LE(e7(inp.center[0]), 119); h.writeInt32LE(e7(inp.center[1]), 123);
  return Buffer.concat([h, root, meta, leaves, ...dataParts]);
}

/** Slippy-map tile helpers. */
export const lon2x = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
export const lat2y = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
export const x2lon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
export const y2lat = (y: number, z: number) => { const n = Math.PI - (2 * Math.PI * y) / 2 ** z; return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))); };
