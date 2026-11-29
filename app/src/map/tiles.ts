/**
 * `goli://z/x/y` protocol for MapLibre: picks the right PMTiles archive (base for
 * z ≤ 12, else the area chunk containing the tile centre), fetches that archive
 * whole on first use, then serves tiles from memory. No HTTP range requests needed.
 */
import * as maplibregl from 'maplibre-gl';
import { PMTiles } from 'pmtiles';
import { fetchBin } from '../fetchbin';

interface TileIndex { bbox: [number, number, number, number]; grid: number; base: string; baseMaxZoom: number; chunkMinZoom: number; chunkMaxZoom: number; archives: { file: string; bytes: number }[] }
/** Logical archive name ('base', 'r1c1') from a file name ('r1c1.pmtiles' or 'r1c1.pmtiles.b64.txt'). */
const logical = (f: string) => f.split('.')[0];

class MemorySource {
  constructor(private key: string, private buf: ArrayBuffer) {}
  getKey() { return this.key; }
  async getBytes(offset: number, length: number) { return { data: this.buf.slice(offset, offset + length) }; }
}

export const tileStats = { archivesLoaded: 0, bytes: 0, tiles: 0 };

export async function registerTiles(base: string): Promise<TileIndex> {
  const idx: TileIndex = await fetch(`${base}tiles/index.json`).then((r) => r.json());
  const archives = new Map<string, Promise<PMTiles>>();
  const archive = (file: string) => {
    let p = archives.get(file);
    if (!p) {
      p = fetchBin(`${base}tiles/${file}`).then(async (buf) => {
        tileStats.archivesLoaded++; tileStats.bytes += buf.byteLength;
        return new PMTiles(new MemorySource(file, buf) as any);
      });
      archives.set(file, p);
    }
    return p;
  };
  const fileByName = new Map(idx.archives.map((a) => [logical(a.file), a.file]));
  const [w, s, e, n] = idx.bbox;
  const x2lon = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
  const y2lat = (y: number, z: number) => { const k = Math.PI - (2 * Math.PI * y) / 2 ** z; return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(k) - Math.exp(-k))); };
  const fileFor = (z: number, x: number, y: number): string | null => {
    if (z <= idx.baseMaxZoom) return idx.base;
    const cx = (x2lon(x, z) + x2lon(x + 1, z)) / 2, cy = (y2lat(y, z) + y2lat(y + 1, z)) / 2;
    if (cx < w || cx > e || cy < s || cy > n) return null;
    const col = Math.min(idx.grid - 1, Math.floor(((cx - w) / (e - w)) * idx.grid));
    const row = Math.min(idx.grid - 1, Math.floor(((n - cy) / (n - s)) * idx.grid));
    return fileByName.get(`r${row}c${col}`) ?? null;
  };
  maplibregl.addProtocol('goli', async (params: { url: string }) => {
    const [z, x, y] = params.url.replace('goli://', '').split('/').map(Number);
    const file = fileFor(z, x, y);
    if (!file) return { data: new Uint8Array(0) };
    const t = await (await archive(file)).getZxy(z, x, y);
    tileStats.tiles++;
    return { data: t ? new Uint8Array(t.data) : new Uint8Array(0) };
  });
  return idx;
}
