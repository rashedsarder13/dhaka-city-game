# Goli (গলি)

A mobile-first browser game on the real map of Dhaka. You ride for a fictional delivery app through real streets. Jam, rain and waterlogging are the opponent, and the small lanes (golis) are your edge.

**Status:** Phase 1 playable prototype — see [PLAN.md](PLAN.md). Play: https://claude.ai/artifact/WCdFHDp7SMM4wPHNZXyeXW (private link).

## Quick start

Requires Node 20+ (developed on Node 24, Windows 11). About 1 GB of free disk for raw data.

```bash
npm install
npm run data              # download sources (cached in data/raw/) and build everything; ~3–5 min on first run
npm run data:step -- landmarks   # re-run a single step
npm run data -- --refresh        # re-download all sources (new OSM extract etc.)
npm test                  # unit tests
npm run typecheck
npm run dev               # play locally (http://localhost:5173, also on your phone via LAN IP)
npm run build             # static site → dist/ (any static host: GitHub/Cloudflare Pages)
npm run perf -- --gpu     # browser smoke + performance test (needs Edge or Chrome)
```

> **Windows note:** run `npm test` from PowerShell or the VS Code terminal. Under Git Bash, vitest resolves the project root through `/e/...` and loads twice ("failed to find the current suite").

`npm run data` **exits non-zero** if the administrative counts are not exactly 50 thanas / 54 DNCC wards / 75 DSCC wards. It still writes every output and report first, so you can read why. Currently it passes (50 / 54 / 75); thana polygon exactness is reported as information in `reports/boundary_verification.md`.

## Pipeline steps

| step | what it does | main outputs |
|---|---|---|
| `osm-extract` | Streams the Geofabrik Bangladesh `.osm.pbf` and clips it to the city bbox | `data/work/osm/*` |
| `osm-features` | Roads with game classes, water polygons/lines, categorised POIs | `data/work/{roads,water,pois}.geojson` |
| `census` | Census 2022 population per thana and ward + the thana↔ward mapping | `data/out/census2022.json` |
| `boundaries` | Ward polygons (DGHS), thana polygons (BBS 2020 + exact derivations), city outlines (COD-AB); cross-checks against the census | `data/out/{wards,thanas,city}.geojson` |
| `landmarks` | Curated + automatic landmarks, each checked OSM ↔ Wikidata | `data/out/landmarks.geojson`, `reports/landmarks.md` |
| `metro` | MRT Line 6 stations (DMTCL list) + OSM geometry + operating status | `data/out/metro.geojson`, `reports/metro.md` |
| `completeness` | OSM completeness per thana/ward (road km/km², buildings/km², per-capita) | `reports/osm_completeness.md` |
| `tiles` | Vector tiles → chunked PMTiles archives | `app/public/data/tiles/` |
| `graph` | Routing graph chunks, places, ward neighbours, thana labels | `app/public/data/` |
| `docs` | Regenerates the source table in DATA_SOURCES.md | `DATA_SOURCES.md` |
| `verify` | Count checks; **fails the build** on mismatch | `reports/boundary_verification.md` |

Layout: `pipeline/` code · `pipeline/config/dhaka.ts` everything city-specific · `data/curated/` hand-made lists (thana reconciliation, landmarks, metro status) · `data/raw/` downloads (not committed) · `data/work/` big intermediates (not committed) · `data/out/` small reviewed outputs (committed) · `reports/` verification reports (committed).

To run on another city or district: add `pipeline/config/<city>.ts` (bbox, sources, expected counts) and the curated lists, then `npm run data -- --city <id>`.

## Attribution

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, licensed under the Open Database Licence (ODbL). Administrative boundaries: Bangladesh Bureau of Statistics (BBS) / OCHA (CC BY-IGO) and DGHS. Population: BBS Population and Housing Census 2022. Landmark cross-checks: Wikidata (CC0). Full list with licences and dates: [DATA_SOURCES.md](DATA_SOURCES.md).

No Google Maps data, tiles or imagery are used. No brand logos or copyrighted photos.

## Docs

- [PLAN.md](PLAN.md) — phases and task list
- [DESIGN.md](DESIGN.md) — game and data design decisions
- [DATA_SOURCES.md](DATA_SOURCES.md) — every dataset, licence, date
- [reports/](reports/) — boundary verification, landmarks, metro, OSM completeness
