/**
 * Deterministic traffic model. Same seed + same edge + same game time → same
 * answer on every device (needed for the daily challenge later).
 *
 * travel time = length / freeSpeed(vehicle, class) × congestion
 * congestion = 1 + peak(t) × classSensitivity × vehicleSensitivity + noise + jam event
 */
import { CLS, FLAG } from '../graph/format';

export type Vehicle = 'bicycle' | 'motorbike' | 'cng';

/** Free-flow speeds, km/h, per road class [arterial, main, street, goli]. */
export const FREE_KMH: Record<Vehicle, [number, number, number, number]> = {
  bicycle: [15, 15, 14, 12],
  motorbike: [34, 28, 21, 14],
  cng: [30, 25, 19, 11],
};
/** How much each class jams at peak (0 = never). */
const CLASS_SENS = [1.8, 1.1, 0.45, 0.1];
/** Bicycles and motorbikes weave through jams; CNGs sit in them. */
const VEHICLE_SENS: Record<Vehicle, number> = { bicycle: 0.45, motorbike: 0.7, cng: 1 };

/** 32-bit integer hash → [0, 1). */
export function hash01(...xs: number[]): number {
  let h = 0x811c9dc5;
  for (const x of xs) {
    h ^= x & 0xffff; h = Math.imul(h, 0x01000193);
    h ^= (x >>> 16) & 0xffff; h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const bump = (t: number, centre: number, width: number) => Math.exp(-(((t - centre) / width) ** 2));
/** Peak factor 0..1 for minutes since midnight: office morning, lunch, evening rush. */
export function peak(min: number): number {
  return Math.min(1, 0.15 + 0.85 * bump(min, 9 * 60, 75) + 0.45 * bump(min, 13 * 60 + 15, 50) + 1.0 * bump(min, 18 * 60 + 30, 100));
}

export const JAM_BUCKET_MIN = 15;
/** A jam event (crash, broken bus, VIP move…) on this edge in this 15-minute bucket? Returns extra multiplier (0 = none). */
export function jamEvent(edgeId: number, cls: number, min: number, seed: number): number {
  if (cls > CLS.MAIN) return 0;
  const bucket = Math.floor(min / JAM_BUCKET_MIN);
  const p = (cls === CLS.ARTERIAL ? 0.05 : 0.025) * (0.4 + peak(min));
  if (hash01(edgeId, bucket, seed, 7) >= p) return 0;
  return 2 + 4 * hash01(edgeId, bucket, seed, 11);
}

export interface EdgeLike { id: number; len: number; cls: number; flags: number }

export function congestion(e: EdgeLike, min: number, seed: number, v: Vehicle, rain = 0): number {
  const noise = 0.25 * (hash01(e.id, Math.floor(min / JAM_BUCKET_MIN), seed, 3) - 0.5);
  let c = 1 + peak(min) * CLASS_SENS[e.cls] * VEHICLE_SENS[v] + Math.max(-0.1, noise);
  c += jamEvent(e.id, e.cls, min, seed) * VEHICLE_SENS[v];
  if (rain > 0) c *= 1 + 0.35 * rain + ((e.flags & FLAG.FLOOD) ? 2 * rain : 0);
  return Math.max(1, c);
}

/** Seconds to traverse an edge; Infinity if this vehicle may not use it. */
export function travelSec(e: EdgeLike, min: number, seed: number, v: Vehicle, rain = 0): number {
  if ((e.flags & FLAG.BIKE_ONLY) && v !== 'bicycle') return Infinity;
  const kmh = FREE_KMH[v][e.cls] * ((e.flags & FLAG.BIKE_ONLY) ? 0.7 : 1);
  return (e.len / 1000 / kmh) * 3600 * congestion(e, min, seed, v, rain);
}
