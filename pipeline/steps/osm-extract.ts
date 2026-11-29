/**
 * Step: clip the country OSM PBF to the city extraction bbox and write a
 * compact, line-delimited cache that every later step reads quickly.
 *
 * Output (data/work/osm/):
 *   ways.ndjson       {id, tags?, refs, coords, partial?}   (all non-building ways touching the bbox)
 *   pois.ndjson       {id, tags, lon, lat}                  (tagged nodes inside the bbox)
 *   relations.ndjson  {id, tags, members}                   (relations referencing kept elements)
 *   buildings.csv     id,lon,lat,levels                     (building centroids — we only need density)
 *   meta.json         header + counts
 *
 * Ways that leave the bbox are kept with the nodes inside it and flagged
 * `partial: true`; this is reported, never silently dropped.
 */
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOSMStream } from 'osm-pbf-parser-node';
import type { CityConfig } from '../config/dhaka.js';
import { fetchSource } from '../lib/download.js';
import { log } from '../lib/log.js';
import { WORK_DIR } from '../lib/paths.js';

type Tags = Record<string, string>;
interface OsmNode { type: 'node'; id: number; lat: number; lon: number; tags?: Tags }
interface OsmWay { type: 'way'; id: number; refs: number[]; tags?: Tags }
interface OsmRel { type: 'relation'; id: number; members: { type: string; ref: number; role: string }[]; tags?: Tags }

const TRIVIAL_TAGS = new Set(['created_by', 'source', 'note', 'fixme', 'FIXME']);
const hasMeaningfulTags = (t?: Tags) => !!t && Object.keys(t).some((k) => !TRIVIAL_TAGS.has(k));
/** Tags that do not make a building interesting on their own. */
const PLAIN_BUILDING_KEY = /^(building(:.*)?|height|min_height|roof:.*|levels|source(:.*)?|addr:.*|note|fixme|start_date|layer|construction|wall|material|colour)$/;

/** Growable sorted node store: ids (Float64) + coords (Int32, 1e-7 deg). */
class NodeStore {
  ids = new Float64Array(1 << 20);
  lon = new Int32Array(1 << 20);
  lat = new Int32Array(1 << 20);
  n = 0;
  sorted = true;
  push(id: number, lon: number, lat: number) {
    if (this.n === this.ids.length) this.grow();
    if (this.n > 0 && id <= this.ids[this.n - 1]) this.sorted = false;
    this.ids[this.n] = id;
    this.lon[this.n] = Math.round(lon * 1e7);
    this.lat[this.n] = Math.round(lat * 1e7);
    this.n++;
  }
  private grow() {
    const g = <T extends Float64Array | Int32Array>(a: T): T => {
      const b = new (a.constructor as any)(a.length * 2);
      b.set(a);
      return b;
    };
    this.ids = g(this.ids); this.lon = g(this.lon); this.lat = g(this.lat);
  }
  index(id: number): number {
    let lo = 0, hi = this.n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = this.ids[mid];
      if (v === id) return mid;
      if (v < id) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }
  coord(i: number): [number, number] {
    return [this.lon[i] / 1e7, this.lat[i] / 1e7];
  }
}

export async function osmExtract(city: CityConfig) {
  const pbf = await fetchSource('geofabrik', city.sources.geofabrik);
  const out = join(WORK_DIR, 'osm');
  mkdirSync(out, { recursive: true });
  const [w, s, e, n] = city.extractBbox;
  const inBox = (lon: number, lat: number) => lon >= w && lon <= e && lat >= s && lat <= n;

  const nodes = new NodeStore();
  const poisOut = createWriteStream(join(out, 'pois.ndjson'));
  const waysOut = createWriteStream(join(out, 'ways.ndjson'));
  const bldOut = createWriteStream(join(out, 'buildings.csv'));
  bldOut.write('id,lon,lat,levels\n');

  const keptWays = new Set<number>();
  const keptNodes = new Set<number>(); // tagged POIs (for relation membership)
  const relations: OsmRel[] = [];
  let header: unknown = null;
  const c = { nodesSeen: 0, nodesInBox: 0, pois: 0, waysSeen: 0, ways: 0, partialWays: 0, buildings: 0, relsSeen: 0 };

  log(`osm-extract: reading ${pbf}`);
  for await (const item of createOSMStream(pbf, { withInfo: false }) as AsyncGenerator<any>) {
    if (!item.type) { header = item; continue; }
    if (item.type === 'node') {
      const nd = item as OsmNode;
      c.nodesSeen++;
      if (!inBox(nd.lon, nd.lat)) continue;
      nodes.push(nd.id, nd.lon, nd.lat);
      c.nodesInBox++;
      if (hasMeaningfulTags(nd.tags)) {
        poisOut.write(JSON.stringify({ id: nd.id, tags: nd.tags, lon: nd.lon, lat: nd.lat }) + '\n');
        keptNodes.add(nd.id);
        c.pois++;
      }

    } else if (item.type === 'way') {
      const wy = item as OsmWay;
      c.waysSeen++;
      if (c.waysSeen === 1 && !nodes.sorted) throw new Error('PBF nodes are not sorted by id; NodeStore needs sorted input');
      const idx: number[] = [];
      let missing = 0;
      for (const r of wy.refs) {
        const i = nodes.index(r);
        if (i >= 0) idx.push(i); else missing++;
      }
      if (idx.length === 0) continue;
      // Plain buildings → centroid only (we just need density). Buildings that carry a name or POI
      // tags (malls, hospitals, offices…) are kept whole — they are landmarks and destinations.
      if (wy.tags?.building && !wy.tags.highway) {
        // Every building counts towards density…
        let x = 0, y = 0;
        for (const i of idx) { x += nodes.lon[i]; y += nodes.lat[i]; }
        bldOut.write(`${wy.id},${(x / idx.length / 1e7).toFixed(7)},${(y / idx.length / 1e7).toFixed(7)},${wy.tags['building:levels'] ?? ''}
`);
        c.buildings++;
        // …but only buildings that carry a name or POI tags are kept whole (landmarks, destinations).
        if (!Object.keys(wy.tags).some((k) => !PLAIN_BUILDING_KEY.test(k))) continue;
      }
      const refs = idx.map((i) => nodes.ids[i]);
      const coords = idx.map((i) => nodes.coord(i));
      const rec: Record<string, unknown> = { id: wy.id, refs, coords };
      if (wy.tags && Object.keys(wy.tags).length) rec.tags = wy.tags;
      if (missing) { rec.partial = true; c.partialWays++; }
      waysOut.write(JSON.stringify(rec) + '\n');
      keptWays.add(wy.id);
      c.ways++;
    } else if (item.type === 'relation') {
      c.relsSeen++;
      relations.push(item as OsmRel);
    }
  }

  // Keep relations that reference kept ways/nodes, then super-relations of those.
  const keptRels = new Set<number>();
  for (const r of relations) {
    if (r.members.some((m) => (m.type === 'way' && keptWays.has(m.ref)) || (m.type === 'node' && keptNodes.has(m.ref)))) keptRels.add(r.id);
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const r of relations) {
      if (!keptRels.has(r.id) && r.members.some((m) => m.type === 'relation' && keptRels.has(m.ref))) keptRels.add(r.id);
    }
  }
  const relsOut = relations.filter((r) => keptRels.has(r.id));
  writeFileSync(join(out, 'relations.ndjson'), relsOut.map((r) => JSON.stringify({ id: r.id, tags: r.tags ?? {}, members: r.members })).join('\n') + '\n');

  await Promise.all([poisOut, waysOut, bldOut].map((s) => new Promise((res) => s.end(res))));
  const meta = { header, bbox: city.extractBbox, counts: { ...c, relations: relsOut.length }, extractedAt: new Date().toISOString() };
  writeFileSync(join(out, 'meta.json'), JSON.stringify(meta, null, 2));
  log(`osm-extract done`, meta.counts);
  return meta;
}
