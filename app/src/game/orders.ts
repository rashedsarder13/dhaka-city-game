/**
 * Order generator: pickups at real food places, drop-offs at real places/homes,
 * weighted by Census 2022 ward population and by time of day. Deterministic for
 * a given seed + order number.
 */
import { haversine } from '../graph/router';
import { hash01 } from './traffic';

/** places.json row: lon, lat, kind, ward, bn, en, node, verified(1/0/-1). */
export type Place = [number, number, string, string, string | null, string | null, number, number];
export interface WardInfo { id: string; cc: 'DNCC' | 'DSCC'; ward: number; pop: number | null; areaKm2: number; thanas: { id: string; pop: number }[]; mainThana: string | null; c: [number, number]; neighbours: string[] }
export interface Offer { id: number; pickup: Place; drop: Place; distM: number; pay: number; newArea: boolean }

/** How attractive a drop-off kind is at a given hour (office lunch, evening homes). */
function kindWeight(kind: string, min: number): number {
  const h = min / 60;
  if (kind === 'home') return h >= 17 || h < 9 ? 3 : 1.2;
  if (kind === 'office') return h >= 11 && h < 15 ? 3 : h >= 9 && h < 17 ? 1.5 : 0.3;
  if (kind === 'landmark') return 1.2;
  if (kind === 'hospital' || kind === 'university' || kind === 'school') return 1;
  return 0.6;
}

export class OrderGen {
  private byWard = new Map<string, Place[]>();
  constructor(private places: Place[], private wards: Map<string, WardInfo>) {
    for (const p of places) { const l = this.byWard.get(p[3]); if (l) l.push(p); else this.byWard.set(p[3], [p]); }
  }

  private weightedPick<T>(items: T[], weight: (x: T) => number, r: number): T | null {
    let tot = 0;
    for (const it of items) tot += Math.max(0, weight(it));
    if (tot <= 0) return null;
    let x = r * tot;
    for (const it of items) { x -= Math.max(0, weight(it)); if (x <= 0) return it; }
    return items[items.length - 1];
  }

  /** Three offers around the rider. Pickups in unlocked wards; drop-offs in unlocked wards or their neighbours. */
  offers(unlocked: Set<string>, near: [number, number], min: number, seed: number, counter: number): Offer[] {
    const out: Offer[] = [];
    const reachable = new Set<string>(unlocked);
    for (const w of unlocked) for (const n of this.wards.get(w)?.neighbours ?? []) reachable.add(n);
    const pickupPool = [...unlocked].flatMap((w) => (this.byWard.get(w) ?? []).filter((p) => p[2] === 'food'));
    const dropPool = [...reachable].flatMap((w) => (this.byWard.get(w) ?? []).filter((p) => p[2] !== 'food'));
    for (let i = 0; i < 12 && out.length < 3; i++) {
      const r = (k: number) => hash01(seed, counter, i, k);
      // Prefer pickups within ~2.5 km of the rider.
      const pickup = this.weightedPick(pickupPool, (p) => {
        const d = haversine(near, [p[0], p[1]]);
        return (d < 2500 ? 1 : 0.15) * (this.wards.get(p[3])?.pop ?? 50000) / 50000;
      }, r(1));
      if (!pickup) break;
      const wantNew = r(2) < 0.35;
      const drop = this.weightedPick(dropPool, (p) => {
        const d = haversine([pickup[0], pickup[1]], [p[0], p[1]]);
        if (d < 600 || d > 3800) return 0;
        const locked = !unlocked.has(p[3]);
        return kindWeight(p[2], min) * ((this.wards.get(p[3])?.pop ?? 50000) / 50000) * (locked ? (wantNew ? 6 : 0.3) : 1);
      }, r(3));
      if (!drop || out.some((o) => o.pickup === pickup || o.drop === drop)) continue;
      const distM = haversine([pickup[0], pickup[1]], [drop[0], drop[1]]) * 1.3;
      const pay = Math.round((35 + 22 * (distM / 1000)) / 5) * 5;
      out.push({ id: counter * 10 + out.length, pickup, drop, distM, pay, newArea: !unlocked.has(drop[3]) });
    }
    return out;
  }
}
