import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RAW_DIR = join(ROOT, 'data', 'raw');
export const WORK_DIR = join(ROOT, 'data', 'work');
/** Small, reviewable outputs that are committed (boundaries, landmarks, population). */
export const OUT_DIR = join(ROOT, 'data', 'out');
/** Hand-curated inputs (committed). */
export const CURATED_DIR = join(ROOT, 'data', 'curated');
export const REPORTS_DIR = join(ROOT, 'reports');
