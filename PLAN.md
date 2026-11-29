# Goli — plan

Mobile-first browser game on the real map of Dhaka. This file is the working plan and task list; it is updated at the end of every phase.

## Constraints discovered on this machine
- Windows 11, Node 24 only. No Python, GDAL, osmium, tippecanoe, make or Docker.
- So the pipeline is **pure Node/TypeScript** (`npm run data`), and tiles are built with a Node vector-tile writer (geojson-vt + vt-pbf → PMTiles) instead of tippecanoe. If you later have tippecanoe available, the tile step can be swapped without touching the rest.
- Public Overpass servers were overloaded during setup (502/timeouts), so the primary OSM source is the **Geofabrik Bangladesh `.osm.pbf` extract** (reproducible, dated). Overpass is used only for small optional queries.

## Phases
| Phase | Goal | Stop & report |
|---|---|---|
| 0 Data | Re-runnable pipeline: OSM roads/water/POIs/metro, boundaries (50 thanas / 54 + 75 wards), Census 2022 population, curated landmarks, verification reports | ✅ stop |
| 1 Grey-box | Pilot area (Panthapath–Karwan Bazar–Farmgate–Tejgaon–Dhanmondi): orders, routing in Web Worker, jam + re-route, scoring; deploy a phone link | ✅ stop |
| 2 Whole city | 50 thanas / 129 wards, fog of war, rain + waterlogging, upgrades, journal, Bangla UI, basic sound | ✅ stop |
| 3 Polish & share | Daily challenge + result card, PWA offline, perf pass, accessibility, attribution screen | ✅ stop |

## Phase 0 tasks
- [x] Project skeleton: `package.json`, TS config, vitest, `npm run data`, `npm test`
- [x] Download step with cache + manifest (URL, date, sha256) → feeds `DATA_SOURCES.md`
- [x] OSM extract: Node PBF reader, clip to Greater Dhaka bbox, build ways/relations → GeoJSON
- [x] Roads + lanes (class, name, name:bn, name:en, oneway, bridge, tunnel, layer)
- [x] Water (rivers, canals, lakes, riverbanks)
- [x] City corporation outlines (HDX COD-AB 2026, BBS)
- [~] Thana polygons: list reconciled (DMP 50 = Census 50) with mapping table; **polygons: only 3/50 exact** (no open source has the current thana lines) → your decision needed
- [~] Ward polygons: DNCC 54/54 ✅ (DGHS, Wayback snapshot 2025-04-22); DSCC 0/75 ❌ (DGHS server returned HTTP 502 all session; never archived)
- [x] Verification script: fails loudly unless 50 / 54 / 75 → `reports/boundary_verification.md`
- [x] Census 2022 population per thana and ward (BBS, via citypopulation.de)
- [x] Landmarks: OSM + Wikidata + curated (106, 81 verified) → `reports/landmarks.md`
- [x] Metro Rail MRT-6: 17/17 DMTCL stations matched in OSM; 16 operating → `reports/metro.md`
- [x] OSM completeness per thana/ward, thin areas flagged → `reports/osm_completeness.md`
- [x] Elevation feasibility: Copernicus GLO-30 sampled — not reliable per road (see DESIGN.md)
- [x] README, DATA_SOURCES, DESIGN; tests; commit

**Phase 0 stopped for review on 2026-11-30.** `npm run data` currently fails on purpose (DSCC wards, thana polygons).

## Later phases (outline)
- **P1:** Vite + TS + MapLibre + PMTiles; routing graph chunked per area, A* in a Web Worker; deterministic seeded traffic; order generator; HUD; deploy to GitHub Pages / Cloudflare Pages.
- **P2:** all chunks, fog of war by thana, rain/waterlogging from elevation + OSM flood tags, shop + upgrades, journal, i18n (bn default / en), subset Bangla font, sound.
- **P3:** daily seed + scoring interface (`ScoreSink` with local impl, leaderboard later), emoji result card, service worker, perf numbers (4× CPU, slow 4G), contrast/font-size settings, attribution screen.

## Phase 1 status (2026-11-30)
Owner decisions: ward data may be used (permission given); every other decision is delegated. Done:
- [x] DSCC wards (129/129), verify passes (50 / 54 / 75)
- [x] Vector tiles → chunked PMTiles (6.0 MB city), routing graph chunks (5.9 MB), places, ward neighbours, thana label points
- [x] Vite + TS + MapLibre game: onboarding ("amar para"), offers, auto-routing in a Web Worker, deterministic traffic, jam pop-up with goli detour, scoring, fog of war by ward, goli discovery, shift summary, journal + credits, Bangla UI with English toggle
- [x] Tests: 24 unit/integration (routing, traffic, graph build, real Dhaka route); browser smoke + perf script
- [x] Playable link (private artifact): https://claude.ai/artifact/WCdFHDp7SMM4wPHNZXyeXW
- [ ] Real-phone test by the owner
