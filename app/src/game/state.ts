/** Saved progress + the scoring interface a future leaderboard will implement. */
import type { Vehicle } from './traffic';

export interface SaveState {
  v: 1;
  homeWard: string | null;
  unlocked: string[];          // ward ids
  taka: number;
  rep: number;                 // 0..5 stars (float)
  deliveries: number;
  day: number;                 // shift counter → daily seed
  vehicle: Vehicle;
  golis: Record<string, [number, number][]>; // way id → simplified geometry of discovered goli
  landmarks: string[];         // visited landmark names
  lang: 'bn' | 'en';
}

const KEY = 'goli.save.v1';
export function newState(): SaveState {
  return { v: 1, homeWard: null, unlocked: [], taka: 0, rep: 3, deliveries: 0, day: 1, vehicle: 'bicycle', golis: {}, landmarks: [], lang: 'bn' };
}
export function load(): SaveState {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (s && s.v === 1) return { ...newState(), ...s };
  } catch { /* storage blocked or corrupt */ }
  return newState();
}
export function save(s: SaveState) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage full or blocked: play continues */ }
}
export function reset() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } }

/** One shift's result: what a leaderboard / thana league will receive. */
export interface ShiftResult {
  day: number; seed: number; deliveries: number; onTime: number; taka: number; golisFound: number;
  homeWard: string | null; homeThana: string | null; finishedAt: string;
}
/** Swap LocalScoreSink for a server-backed sink when a backend exists (daily challenge, thana league). */
export interface ScoreSink { submit(r: ShiftResult): Promise<void>; history(): Promise<ShiftResult[]> }
export class LocalScoreSink implements ScoreSink {
  private key = 'goli.scores.v1';
  async submit(r: ShiftResult) {
    const h = await this.history();
    h.push(r);
    try { localStorage.setItem(this.key, JSON.stringify(h.slice(-50))); } catch { /* ignore */ }
  }
  async history(): Promise<ShiftResult[]> {
    try { return JSON.parse(localStorage.getItem(this.key) ?? '[]'); } catch { return []; }
  }
}
