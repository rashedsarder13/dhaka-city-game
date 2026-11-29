# Goli — design decisions

Living document. Each decision says what we chose, why, and whether it is a default you may overrule.

## Product
- **Fantasy:** a rider for a fictional delivery app, **"ঝটপট" (Jhotpot)**, working real Dhaka streets. Vehicle ladder: bicycle → motorbike → CNG. *(Default: name can change; it must stay fictional and must not resemble a real company.)*
- **Opponent:** jam, rain and waterlogging. **Edge:** knowing the golis (small lanes).
- **Sessions:** 2–5 minutes. **Hook:** find "amar para" on the map. **Share:** daily challenge with a Wordle-style card (Phase 3).
- **Tone:** light Bangla humour. No political events, no politicians as characters or in jokes. Real place names stay as they are on the map, even when a place is named after a historical person (e.g. Sher-e-Bangla Nagar is a thana). Landmarks whose *current* name is politically contested were left out of the curated list (e.g. Chandrima Udyan/Zia Udyan, Shishu Park). *(Default — tell me if you want a stricter rule.)*

## Map data decisions (Phase 0)
- **Primary OSM source = Geofabrik Bangladesh extract**, clipped to 90.25–90.60 E, 23.60–23.98 N (city + ~8 km margin). Overpass was overloaded during setup, and an extract is dated and reproducible.
- **Game road classes** (`pipeline/steps/osm-features.ts`):
  | class | OSM highway | role in game |
  |---|---|---|
  | arterial | motorway, trunk, primary (+ links) | fastest when clear, jams hardest, jam hotspots at junctions |
  | main | secondary, tertiary (+ links) | medium |
  | street | residential, unclassified, road | default local roads |
  | **goli** | living_street, service, track, pedestrian, path, footway, steps, cycleway | the shortcut layer: slower top speed, rarely jammed, "discovered" when first ridden; some are bicycle-only (footway/steps/path) |
  | none | construction, proposed, platforms, corridors… | not routable |
  Dhaka mappers tag many narrow lanes as `living_street` (8.3k ways), so those count as golis.
- **Oneway:** OSM `oneway`, `junction=roundabout` and motorways are oneway. Phase 1 decides whether bicycles may ride against oneway on golis (realistic but debatable). *(Default: no, except footways.)*
- **Bangla/English names:** `name:bn`/`name:en` win. Otherwise a `name` in Bengali script counts as Bangla and a Latin one as English. Nothing is transliterated or translated by machine. Missing names show as "নামহীন গলি / unnamed lane".
- **Unicode:** Bangla strings are compared in NFD without ZWJ/ZWNJ. DMTCL and OSM encode ড়/য় differently, and comparing raw strings silently failed for 6 metro stations.

## Administrative units
- **Thanas:** the canonical list is the 50 thanas of Census 2022 (which match the DMP list 1:1 after spelling aliases). See `data/curated/thanas.json` and `reports/boundary_verification.md`.
- **Wards:** DNCC 1–54 and DSCC 1–75 (the post-2016 scheme). Census code "98" in DNCC is the Cantonment non-ward area; it is not a ward and is excluded from counts.
- **Polygon policy:** a thana or ward only gets a polygon from a real source. Derived polygons are allowed only when they are exact by construction (a newer thana that Census 2022 defines as whole wards = the union of those ward polygons). Otherwise the build reports the gap and **fails** on the 50/54/75 check rather than guessing.
- **Decision (2026-11-30): wards are the unlock unit.** All 129 wards come from one government source (DGHS) and match Census 2022 exactly. Thanas are shown as labels and as groupings of wards (Census 2022 ward→thana mapping; a split ward belongs to the thana holding most of its population). The verify step still fails on wrong 50 / 54 / 75 counts; "exact thana polygon" is now informational.
- **DSCC wards** come from a pinned GeoJSON mirror of the same DGHS layers (the live DGHS server returned 502 all through Nov 2026). The mirror's DNCC half matches the original DGHS file per ward with IoU ≥ 0.9998.

## Landmarks
- **verified = two independent sources agree**: an OSM feature and a Wikidata item within a per-landmark tolerance (default 300 m; larger for campuses, lakes, rivers, the airport). Fallback second source: an official address (e.g. Petrocentre, 3 Kawran Bazar C/A from petrobangla.org.bd) that must lie within a stated distance of a known place.
- Unverified landmarks may appear in game but are drawn with a dashed marker and say why in the journal. Landmarks that cannot be placed reliably are **held**, not guessed (currently Titas Gas Bhaban and Banga Bazar).
- Coordinates come from OSM (the map the player sees), so markers sit on the map's own buildings.

## Metro
- MRT Line 6. Station list and order from DMTCL. Operating status is set by hand in `data/curated/metro.json` with dated citations: **Uttara North → Motijheel, 16 stations** (checked 2026-11-29). Kamalapur is under construction, expected July 2027 (not confirmed).
- **Proposal (challenge welcome):** metro is a *fast-travel* option with a fare and a walk to/from the station. Only 5 entrances are mapped in OSM, so the station node is the entry point unless entrances exist.

## Elevation / waterlogging (finding for Phase 2)
- Copernicus GLO-30 (a 30 m DSM) was sampled. City-wide values look plausible (p5 1.5 m, median 6.2 m, p95 15.8 m), but individual points are not: the Buriganga river surface reads 15.8 m and Hatirjheel 14.1 m. A DSM includes buildings and radar noise over water, and that error is as large as Dhaka's whole relief.
- **Plan:** don't use raw DSM per road. Options for Phase 2: (a) heavily smoothed DEM (≥ 500 m) as a coarse "low area" layer, (b) FABDEM (bare-earth, but **CC BY-NC-SA — non-commercial**: your licence call), (c) curated waterlogging hotspots, each with a cited news source. *(Default: a + c.)*

## Technical
- Pure Node/TypeScript pipeline (`npm run data`), because the dev machine has no Python/GDAL/tippecanoe/Docker. Steps are re-runnable one at a time: `npm run data:step -- <name>`.
- City-specific settings live in `pipeline/config/<city>.ts`. Steps only read from config and `data/curated/`, so another city needs a new config and curated lists, not new code.
- The verify step runs last and exits non-zero on wrong counts, after every other output and report has been written.

## Phase 1 game decisions (2026-11-30)
- **Whole city playable, not just the pilot.** The pilot ward (DNCC-26, Karwan Bazar/Tejgaon) is the one-tap default start; any ward can be your "amar para".
- **Loop:** 3 order cards (real food place → real shop/office/home/landmark) → tap one → the rider auto-routes to the pickup, then the drop-off → pay on time, half if late, tip if very early. Order weights: Census 2022 ward population × time of day (offices at lunch, homes in the evening).
- **Time:** 1 real second = 15 game seconds. A shift is 60 riding minutes from 9:00 (morning rush), about 4–5 real minutes. Then a summary with an emoji card (the start of the daily challenge).
- **Traffic:** deterministic (seeded hash) per edge and 15-minute bucket. Rush-hour curve (9:00, 13:15, 18:30). Arterials jam most, golis hardly. Bicycles weave through jams (45 % of the delay), motorbikes 70 %, CNGs 100 %. Random "jam events" on arterial/main roads trigger the pop-up: sit in it, or take the goli detour (time-dependent A* with the jam avoided and main roads penalised). Both ETAs are shown.
- **Golis:** riding a goli edge for the first time "discovers" it: +৳3, a teal line on your map, kept in localStorage.
- **Fog of war:** locked wards are dark, their neighbours half-dark. Delivering into a locked ward unlocks it. A third of offers deliberately go to a neighbouring locked ward ("নতুন এলাকা!").
- **Labels are HTML, not map text.** MapLibre's canvas text has no complex-script shaping, so Bengali conjuncts would break. Thana labels, popups and the HUD are HTML (Noto Sans Bengali subset, self-hosted), with greedy declutter by population.
- **Map tiles:** PMTiles v3 written by our own Node writer (`pipeline/lib/pmtiles-writer.ts`, read back with the official reader in a test). One z10–12 archive plus a 3 × 3 grid of z13–15 archives, each fetched whole the first time the view needs it. No HTTP range requests are required, so any static host works.
- **Not yet in Phase 1:** rain/waterlogging, upgrades/shop, metro fast-travel, sound, swipe-at-junction controls, PWA offline. These are Phase 2/3.
