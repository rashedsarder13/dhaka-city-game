/**
 * City configuration. Everything city-specific lives here so the pipeline can
 * later be pointed at another city/district by adding a sibling config.
 */
export interface CityConfig {
  id: string;
  name: { en: string; bn: string };
  /** [west, south, east, north] — OSM extraction bbox (city extent + margin). */
  extractBbox: [number, number, number, number];
  sources: Record<string, SourceDef>;
  /** Hard expectations; the verify step fails the build if any is not met. */
  expected: {
    thanas: number;
    wardsBy: Record<string, number>; // city corporation code -> ward count
  };
}

export interface SourceDef {
  url: string;
  /** Local file name under data/raw/<id>/ */
  file: string;
  licence: string;
  attribution: string;
  usedFor: string;
  /** Tried in order if the primary URL fails (e.g. a Wayback Machine snapshot). */
  fallbackUrls?: string[];
  /** Extra intermediate CA (PEM file under pipeline/certs/) for servers that send an incomplete chain. */
  extraCa?: string;
  /** Optional: request headers (e.g. a polite UA). */
  headers?: Record<string, string>;
}

const UA = { 'User-Agent': 'goli-data-pipeline/0.1 (open-source game data build)' };

export const dhaka: CityConfig = {
  id: 'dhaka',
  name: { en: 'Dhaka', bn: 'ঢাকা' },
  extractBbox: [90.25, 23.6, 90.6, 23.98],
  sources: {
    geofabrik: {
      url: 'https://download.geofabrik.de/asia/bangladesh-latest.osm.pbf',
      file: 'bangladesh-latest.osm.pbf',
      licence: 'ODbL 1.0',
      attribution: '© OpenStreetMap contributors',
      usedFor: 'Roads, lanes, water, POIs, buildings, metro rail, OSM admin boundaries',
    },
    codab: {
      url: 'https://data.humdata.org/dataset/401d3fae-4262-48c9-891f-461fd776d49b/resource/cec2abe3-d8b7-4025-9362-9f7e780f2a07/download/bgd_admin_boundaries.geojson.zip',
      file: 'bgd_admin_boundaries.geojson.zip',
      licence: 'CC BY-IGO',
      attribution: 'Bangladesh Bureau of Statistics (BBS) via OCHA / HDX COD-AB',
      usedFor: 'Dhaka North / South City Corporation outer boundaries (cross-check)',
    },
    geoboundariesAdm3: {
      url: 'https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/BGD/ADM3/geoBoundaries-BGD-ADM3.geojson',
      file: 'geoBoundaries-BGD-ADM3.geojson',
      licence: 'CC BY 3.0 IGO',
      attribution: 'Bangladesh Bureau of Statistics (BBS), OCHA ROAP — via geoBoundaries (Runfola et al. 2020)',
      usedFor: 'Thana polygons (2020 vintage, 41 metropolitan thanas)',
    },
    dghsDncc: {
      url: 'https://dashboard.dghs.gov.bd/files/geojason/phc/dncc.js',
      fallbackUrls: ['https://web.archive.org/web/20250422141623id_/https://dashboard.dghs.gov.bd/files/geojason/phc/dncc.js'],
      file: 'dncc.js',
      licence: 'Government of Bangladesh public dashboard data; used with the project owner’s permission (2026-11-30)',
      attribution: 'Directorate General of Health Services (DGHS), EPI GIS dashboard',
      usedFor: 'DNCC ward polygons (54 wards)',
      headers: { 'User-Agent': 'Mozilla/5.0 (goli-data-pipeline)' },
    },
    dghsDscc: {
      url: 'https://dashboard.dghs.gov.bd/files/geojason/phc/dscc.js',
      // Live DGHS server returned HTTP 502 throughout Nov 2026 and dscc.js was never archived.
      // Fallback: a GeoJSON mirror of the same DGHS layers (all 129 wards), pinned to a commit.
      // Its DNCC half matches the original DGHS dncc.js with IoU >= 0.9998 per ward (rounding only).
      fallbackUrls: ['https://raw.githubusercontent.com/scornik/Dengue-Watch-BD/89e965728a0857d6519f6a7ea004f4683dc5738b/supabase/seed/wards.geojson'],
      file: 'dscc.js',
      licence: 'Government of Bangladesh public dashboard data; used with the project owner’s permission (2026-11-30)',
      attribution: 'Directorate General of Health Services (DGHS), EPI GIS dashboard',
      usedFor: 'DSCC ward polygons (75 wards)',
      headers: { 'User-Agent': 'Mozilla/5.0 (goli-data-pipeline)' },
    },
    dmtclStations: {
      url: 'https://dmtcl.gov.bd/pages/static-pages/6922e038933eb65569e260f0',
      file: 'mrt6_stations.html',
      licence: 'Government of Bangladesh website (facts cited; page not redistributed)',
      attribution: 'Dhaka Mass Transit Company Limited (DMTCL)',
      usedFor: 'Official MRT Line 6 station list and order',
      // dmtcl.gov.bd omits its intermediate certificate; browsers/curl fetch it via AIA, Node does not.
      extraCa: 'sectigo-dv-r36.pem',
      headers: { 'User-Agent': 'Mozilla/5.0 (goli-data-pipeline)' },
    },
    cityPopDncc: {
      url: 'https://citypopulation.de/en/bangladesh/dhakanorthcity/admin/',
      file: 'dncc_admin.html',
      licence: 'Census figures: BBS (public). Page: © Thomas Brinkhoff, citypopulation.de — figures cited, page not redistributed',
      attribution: 'BBS Population and Housing Census 2022, via citypopulation.de',
      usedFor: 'Census 2022 population per thana and ward (DNCC); thana↔ward mapping',
      headers: UA,
    },
    cityPopDscc: {
      url: 'https://citypopulation.de/en/bangladesh/dhakasouthcity/admin/',
      file: 'dscc_admin.html',
      licence: 'Census figures: BBS (public). Page: © Thomas Brinkhoff, citypopulation.de — figures cited, page not redistributed',
      attribution: 'BBS Population and Housing Census 2022, via citypopulation.de',
      usedFor: 'Census 2022 population per thana and ward (DSCC); thana↔ward mapping',
      headers: UA,
    },
  },
  expected: {
    thanas: 50,
    wardsBy: { DNCC: 54, DSCC: 75 },
  },
};
