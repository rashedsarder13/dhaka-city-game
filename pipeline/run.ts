/**
 * Data pipeline entry point.
 *   npm run data                 # all steps
 *   npm run data:step -- <name>  # one step (e.g. osm-extract, boundaries, verify)
 *   npm run data -- --refresh    # re-download sources
 *   npm run data -- --city dhaka
 */
import { dhaka, type CityConfig } from './config/dhaka.js';
import { log, warnings } from './lib/log.js';
import { osmExtract } from './steps/osm-extract.js';
import { osmFeatures } from './steps/osm-features.js';
import { census } from './steps/census.js';
import { boundaries } from './steps/boundaries.js';
import { landmarks } from './steps/landmarks.js';
import { metro } from './steps/metro.js';
import { completeness } from './steps/completeness.js';
import { docs } from './steps/docs.js';
import { tiles } from './steps/tiles.js';
import { graph } from './steps/graph.js';
import { verify } from './steps/verify.js';

const CITIES: Record<string, CityConfig> = { dhaka };

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] ?? true : undefined;
};
const city = CITIES[(flag('--city') as string) ?? 'dhaka'];
if (!city) throw new Error(`Unknown city; known: ${Object.keys(CITIES).join(', ')}`);
const only = flag('--only') as string | undefined;

type Step = { name: string; run: (c: CityConfig) => Promise<unknown> };
const STEPS: Step[] = [
  { name: 'osm-extract', run: osmExtract },
  { name: 'osm-features', run: osmFeatures },
  { name: 'census', run: census },
  { name: 'boundaries', run: boundaries },
  { name: 'landmarks', run: landmarks },
  { name: 'metro', run: metro },
  { name: 'completeness', run: completeness },
  { name: 'tiles', run: tiles },
  { name: 'graph', run: graph },
  { name: 'docs', run: docs },
  // verify must stay last: it fails the build on wrong counts, after all outputs exist.
  { name: 'verify', run: verify },
];

let failed = false;
for (const step of STEPS) {
  if (only && step.name !== only) continue;
  log(`▶ ${step.name}`);
  try {
    await step.run(city);
  } catch (e) {
    failed = true;
    console.error(`✖ step ${step.name} failed:\n`, e instanceof Error ? e.message : e);
    break;
  }
}
if (warnings.length) log(`${warnings.length} warning(s) — see reports/`);
if (failed) process.exit(1);
