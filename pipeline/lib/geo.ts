import * as turf from '@turf/turf';
import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from 'geojson';

export type Poly = Feature<Polygon | MultiPolygon>;

export const km2 = (f: Poly | null | undefined) => (f ? turf.area(f) / 1e6 : 0);

/** Normalise a (possibly self-intersecting) polygon by unioning it with itself. */
export function clean(f: Poly): Poly {
  try {
    const u = turf.union(turf.featureCollection([f]));
    if (u) return { ...u, properties: f.properties } as Poly;
  } catch { /* fall through */ }
  return f;
}

export function union(fs: Poly[]): Poly | null {
  const list = fs.filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return clean(list[0]);
  return turf.union(turf.featureCollection(list)) as Poly | null;
}

export function intersect(a: Poly, b: Poly): Poly | null {
  return turf.intersect(turf.featureCollection([a, b])) as Poly | null;
}

export function difference(a: Poly, b: Poly | null): Poly | null {
  if (!b) return a;
  return turf.difference(turf.featureCollection([a, b])) as Poly | null;
}

/** Drop polygon parts smaller than minKm2 (slivers from mixing sources). */
export function dropSlivers(f: Poly | null, minKm2: number): Poly | null {
  if (!f) return null;
  const parts: Position[][][] = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
  const keep = parts.filter((p) => turf.area(turf.polygon(p)) / 1e6 >= minKm2);
  if (!keep.length) return null;
  return { ...f, geometry: keep.length === 1 ? { type: 'Polygon', coordinates: keep[0] } : { type: 'MultiPolygon', coordinates: keep } };
}

export function roundCoords<T extends Feature>(f: T, nd = 6): T {
  const p = 10 ** nd;
  const r = (c: any): any => (typeof c[0] === 'number' ? c.map((v: number) => Math.round(v * p) / p) : c.map(r));
  return { ...f, geometry: f.geometry ? { ...f.geometry, coordinates: r((f.geometry as any).coordinates) } : f.geometry };
}

export const fc = <T extends Feature>(features: T[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/** Parse `var x={type: "FeatureCollection", ...}` (JS object literal with unquoted keys) as JSON. */
export function parseJsObjectLiteral(text: string): any {
  let b = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  b = b.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":').replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(b);
}
