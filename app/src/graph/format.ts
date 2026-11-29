/** Decoder for graph chunks written by pipeline/steps/graph.ts (keep layouts in sync). */
export const CLS = { ARTERIAL: 0, MAIN: 1, STREET: 2, GOLI: 3 } as const;
export const FLAG = { ONEWAY: 1, BRIDGE: 2, BIKE_ONLY: 4, FLOOD: 8 } as const;

export interface Edge {
  id: number; a: number; b: number; len: number; cls: number; flags: number; way: number;
  nameBn: string | null; nameEn: string | null;
  /** Full geometry a → b (lon, lat pairs), endpoints included. */
  geom: Float32Array;
}
export interface Chunk { nodes: { id: number; lon: number; lat: number }[]; edges: Edge[] }
export interface GraphIndex { version: number; bbox: [number, number, number, number]; cell: number; nodes: number; edges: number; chunks: { cell: string; file: string; nodes: number; edges: number; bytes: number }[] }

export function decodeChunk(buf: ArrayBuffer): Chunk {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'GOLI') throw new Error('bad graph chunk');
  const version = dv.getUint32(4, true);
  if (version !== 2) throw new Error(`unsupported graph chunk version ${version}`);
  const nN = dv.getUint32(8, true), nE = dv.getUint32(12, true), nC = dv.getUint32(16, true), nameBytes = dv.getUint32(20, true);
  let o = 24;
  const nodes: Chunk['nodes'] = new Array(nN);
  const nodePos = new Map<number, [number, number]>();
  for (let i = 0; i < nN; i++, o += 12) {
    const id = dv.getUint32(o, true), lon = dv.getFloat32(o + 4, true), lat = dv.getFloat32(o + 8, true);
    nodes[i] = { id, lon, lat };
    nodePos.set(id, [lon, lat]);
  }
  const eo = o;
  o += nE * 36;
  const coords = new Float32Array(buf.slice(o, o + nC * 8));
  o += nC * 8;
  const names: [string | null, string | null][] = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o, nameBytes)));
  const edges: Edge[] = new Array(nE);
  for (let i = 0; i < nE; i++) {
    const p = eo + i * 36;
    const a = dv.getUint32(p, true), b = dv.getUint32(p + 4, true);
    const nm = dv.getInt32(p + 16, true), c0 = dv.getUint32(p + 24, true), cn = dv.getUint32(p + 28, true);
    const geom = new Float32Array((cn + 2) * 2);
    const pa = nodePos.get(a)!, pb = nodePos.get(b)!;
    geom[0] = pa[0]; geom[1] = pa[1];
    geom.set(coords.subarray(c0 * 2, (c0 + cn) * 2), 2);
    geom[geom.length - 2] = pb[0]; geom[geom.length - 1] = pb[1];
    edges[i] = {
      id: dv.getUint32(p + 32, true), a, b, len: dv.getFloat32(p + 8, true), cls: dv.getUint8(p + 12), flags: dv.getUint8(p + 13),
      way: dv.getUint32(p + 20, true), nameBn: nm >= 0 ? names[nm][0] : null, nameEn: nm >= 0 ? names[nm][1] : null, geom,
    };
  }
  return { nodes, edges };
}

export const cellOf = (idx: GraphIndex, lon: number, lat: number) => `${Math.floor((lon - idx.bbox[0]) / idx.cell)}_${Math.floor((lat - idx.bbox[1]) / idx.cell)}`;
