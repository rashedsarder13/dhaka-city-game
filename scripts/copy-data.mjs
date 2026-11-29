// Copy generated game data next to a build (vite copies public/ for the normal build already).
import { cpSync, existsSync } from 'node:fs';
const out = process.argv[2] ?? 'dist-single';
if (!existsSync('app/public/data/tiles/index.json')) { console.error('Run `npm run data` first'); process.exit(1); }
cpSync('app/public/data', `${out}/data`, { recursive: true });
// Fallback MapLibre worker file for hosts that block blob: workers (see main.ts).
cpSync('node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs', `${out}/data/maplibre-gl-worker.mjs`);
console.log(`copied app/public/data → ${out}/data`);
