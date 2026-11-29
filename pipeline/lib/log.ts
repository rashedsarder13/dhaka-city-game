const t0 = Date.now();
export function log(...args: unknown[]) {
  const s = ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
  console.log(`[${s}s]`, ...args);
}

/** Collected warnings end up in reports so nothing is skipped silently. */
export const warnings: string[] = [];
export function warn(msg: string) {
  warnings.push(msg);
  console.warn('  ⚠', msg);
}
