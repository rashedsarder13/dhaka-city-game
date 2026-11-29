import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, MapGeoJSONFeature } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import '@fontsource/noto-sans-bengali/bengali-400.css';
import '@fontsource/noto-sans-bengali/bengali-700.css';
import '@fontsource/noto-sans-bengali/latin-400.css';
import '@fontsource/noto-sans-bengali/latin-700.css';
import './styles.css';
import { buildStyle, C } from './map/style';
import { registerTiles, tileStats } from './map/tiles';
import { RouterClient } from './graph/client';
import type { Route } from './graph/router';
import { CLS } from './graph/format';
import { jamEvent, travelSec } from './game/traffic';
import { OrderGen, type Offer, type Place, type WardInfo } from './game/orders';
import { load, save, reset, newState, LocalScoreSink, type ShiftResult } from './game/state';
import { clock, getLang, km, mins, num, pick, setLang, t, taka } from './i18n';

const BASE = new URL('data/', location.href).href;
const TIME_SCALE = 15;          // game seconds per real second
const SHIFT_START = 9 * 60;     // 9:00 — office rush
const SHIFT_LEN = 60;           // game minutes of riding per shift
const PILOT_WARD = 'DNCC-26';   // Karwan Bazar / Tejgaon area (pilot)

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const icon = (path: string, size = 22) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', String(size)); s.setAttribute('height', String(size)); s.innerHTML = path; return s; };
const ICON = {
  bike: '<circle cx="5.5" cy="16.5" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18.5" cy="16.5" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5.5 16.5 9 9h6l3.5 7.5M9 9l3 7.5 3-7.5M14 6h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  bag: '<path d="M6 8h12l-1 12H7L6 8Z" fill="currentColor"/><path d="M9 8V6a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="2"/>',
  pin: '<path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Z" fill="currentColor"/><circle cx="12" cy="9" r="2.6" fill="#fff"/>',
};

// ---------- state ----------
let S = load();
setLang(S.lang);
const scores = new LocalScoreSink();
let wards = new Map<string, WardInfo>();
let thanaNames = new Map<string, { bn: string; en: string }>();
let places: Place[] = [];
let gen: OrderGen;
let router: RouterClient;
let map: maplibregl.Map;

type Phase = 'boot' | 'choose' | 'offers' | 'riding' | 'jam' | 'summary';
let phase: Phase = 'boot';
let clockMin = SHIFT_START;
let seed = 0;
let orderCounter = 0;
let riderNode = -1;
let riderPos: [number, number] = [90.3935, 23.7515];
let offers: Offer[] = [];
let shift = { deliveries: 0, onTime: 0, taka: 0, golis: 0 };
let follow = true;

interface Ride { offer: Offer; leg: 'toPickup' | 'toDrop'; route: Route; next: Route | null; i: number; frac: number; stepDur: number | null; cum: number[]; deadline: number; warned: Set<number> }
let ride: Ride | null = null;

// ---------- helpers ----------
const wardLabel = (id: string) => {
  const w = wards.get(id);
  if (!w) return id;
  return `${t('ward')} ${num(w.ward)} · ${w.cc === 'DNCC' ? t('north') : t('south')}`;
};
const thanaLabel = (id: string | null) => { if (!id) return ''; const n = thanaNames.get(id); return n ? pick(n.bn, n.en) : id; };
const placeName = (p: Place) => pick(p[4], p[5]) || (p[2] === 'home' ? t('home') : t('unnamed'));
const placeLine = (p: Place) => `${placeName(p)} · ${thanaLabel(wards.get(p[3])?.mainThana ?? null)}`;
let toastTimer = 0;
function toast(msg: string, ms = 2600) {
  const tEl = $('toast');
  tEl.textContent = msg; tEl.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { tEl.hidden = true; }, ms);
}
function modal(build: (card: HTMLElement) => void) {
  const card = $('modal-card');
  card.replaceChildren();
  build(card);
  $('modal').hidden = false;
}
const closeModal = () => { $('modal').hidden = true; };
function button(label: string, onClick: () => void, cls = 'btn') { const b = el('button', cls, label) as HTMLButtonElement; b.type = 'button'; b.onclick = onClick; return b; }

function hud() {
  $('hud-taka').textContent = taka(S.taka);
  const hc = $('hud-clock');
  hc.textContent = phase === 'choose' ? t('appName') : clock(clockMin);
  const left = Math.max(0, Math.min(1, (SHIFT_START + SHIFT_LEN - clockMin) / SHIFT_LEN));
  hc.style.setProperty('--left', phase === 'choose' ? '0%' : `${Math.round(left * 100)}%`);
  hc.title = `${t('shiftLeft')} ${mins(left * SHIFT_LEN * 60)}`;
  const ng = Object.keys(S.golis).length;
  $('hud-golis').textContent = getLang() === 'bn' ? `${num(ng)} ${t('golis')}` : `${ng} ${ng === 1 ? 'goli' : 'golis'}`;
  $('btn-lang').textContent = getLang() === 'bn' ? 'EN' : 'বাং';
}

// ---------- map ----------
async function initMap() {
  if (import.meta.env.MODE === 'single') {
    // Inline build: prefer a blob worker; if the host's CSP forbids blob workers, load the copy in data/.
    const blobOk = await new Promise<boolean>((res) => {
      try {
        const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })), { type: 'module' });
        const done = (ok: boolean) => { w.terminate(); res(ok); };
        w.onmessage = () => done(true); w.onerror = () => done(false);
        setTimeout(() => done(false), 1500);
      } catch { res(false); }
    });
    if (blobOk) {
      const src = (await import('maplibre-gl/dist/maplibre-gl-worker.mjs?raw')).default;
      maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    } else maplibregl.setWorkerUrl(new URL('data/maplibre-gl-worker.mjs', location.href).href);
  } else {
    maplibregl.setWorkerUrl((await import('maplibre-gl/dist/maplibre-gl-worker.mjs?url')).default);
  }
  await registerTiles(BASE);
  map = new maplibregl.Map({
    container: 'map', style: buildStyle(), center: [90.392, 23.765], zoom: 11.6,
    minZoom: 10, maxZoom: 18, maxBounds: [[90.2, 23.55], [90.65, 24.02]],
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2), fadeDuration: 0, dragRotate: false, pitchWithRotate: false, touchPitch: false,
    attributionControl: { compact: true, customAttribution: '© OpenStreetMap contributors · DGHS · BBS' },
  });
  map.touchZoomRotate.disableRotation();
  await new Promise<void>((res) => map.once('load', () => res()));

  // Fog of war (wards), discovered golis, route, landmarks, metro.
  map.addSource('wards', { type: 'geojson', data: `${BASE}wards.geojson`, promoteId: 'id' });
  map.addLayer({ id: 'fog', type: 'fill', source: 'wards', paint: {
    'fill-color': C.fog,
    'fill-opacity': ['case', ['boolean', ['feature-state', 'open'], false], 0, ['boolean', ['feature-state', 'near'], false], 0.28, 0.5],
  } });
  map.addLayer({ id: 'ward-open-line', type: 'line', source: 'wards', paint: {
    'line-color': '#ffffff', 'line-width': ['case', ['boolean', ['feature-state', 'open'], false], 2, 0], 'line-opacity': 0.9 } });
  map.addLayer({ id: 'ward-pick', type: 'line', source: 'wards', paint: {
    'line-color': '#ff3d7f', 'line-width': ['case', ['boolean', ['feature-state', 'pick'], false], 4, 0] } });
  map.addSource('golis', { type: 'geojson', data: golisFC() });
  map.addLayer({ id: 'golis-glow', type: 'line', source: 'golis', layout: { 'line-cap': 'round' }, paint: { 'line-color': C.discovered, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2, 17, 8], 'line-opacity': 0.85 } });
  map.addSource('route-next', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'route-next', type: 'line', source: 'route-next', layout: { 'line-cap': 'round' }, paint: { 'line-color': C.route, 'line-width': 4, 'line-opacity': 0.45, 'line-dasharray': [1, 1.5] } });
  map.addSource('route', { type: 'geojson', data: emptyFC() });
  map.addLayer({ id: 'route-case', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 9 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.route, 'line-width': 5 } });
  map.addSource('landmarks', { type: 'geojson', data: landmarksFC() });
  map.addLayer({ id: 'landmarks', type: 'circle', source: 'landmarks', minzoom: 12, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3, 16, 7],
    'circle-color': ['case', ['==', ['get', 'v'], 1], '#e4572e', '#ffffff'],
    'circle-stroke-color': '#e4572e', 'circle-stroke-width': ['case', ['==', ['get', 'v'], 1], 1.5, 2] } });
  map.addSource('metro', { type: 'geojson', data: `${BASE}metro.geojson` });
  map.addLayer({ id: 'metro-stations', type: 'circle', source: 'metro', filter: ['==', ['get', 'kind'], 'station'], paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3, 16, 8],
    'circle-color': ['case', ['==', ['get', 'status'], 'operating'], C.metro, '#ffffff'], 'circle-stroke-color': C.metro, 'circle-stroke-width': 2 } });

  map.on('click', onMapClick);
  map.on('dragstart', () => { if (phase === 'riding') { follow = false; renderSheet(); } });
  map.on('zoom', () => document.body.classList.toggle('show-thanas', map.getZoom() < 13.3));
  document.body.classList.toggle('show-thanas', map.getZoom() < 13.3);
}

const landmarksFC = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: places.filter((p) => p[2] === 'landmark').map((p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p[0], p[1]] }, properties: { bn: p[4], en: p[5], v: p[7] } })) });
let waitPlaces: () => Promise<void> = async () => {};
const emptyFC = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });
const golisFC = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: Object.values(S.golis).map((c) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} })) });
const src = (id: string) => map.getSource(id) as GeoJSONSource;

function applyFog() {
  const open = new Set(S.unlocked);
  const near = new Set<string>();
  for (const w of open) for (const n of wards.get(w)?.neighbours ?? []) if (!open.has(n)) near.add(n);
  for (const id of wards.keys()) map.setFeatureState({ source: 'wards', id }, { open: open.has(id), near: near.has(id) });
}

function thanaMarkers(list: { id: string; bn: string; en: string; c: [number, number] | null; pop?: number }[]) {
  for (const th of [...list].sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0))) {
    if (!th.c) continue;
    const e = el('div', 'thana-label');
    e.dataset.bn = th.bn; e.dataset.en = th.en;
    e.textContent = pick(th.bn, th.en);
    new maplibregl.Marker({ element: e, anchor: 'center' }).setLngLat(th.c).addTo(map);
    thanaOrder.push(e);
  }
  map.on('moveend', declutter);
  declutter();
}
/** Hide thana labels that overlap a more populous neighbour (greedy, by screen boxes). */
let thanaOrder: HTMLElement[] = [];
function declutter() {
  if (!document.body.classList.contains('show-thanas')) return;
  const kept: DOMRect[] = [];
  for (const e of thanaOrder) {
    e.style.visibility = 'visible';
    const r = e.getBoundingClientRect();
    const hit = kept.some((k) => !(r.right + 4 < k.left || r.left - 4 > k.right || r.bottom + 2 < k.top || r.top - 2 > k.bottom));
    if (hit) e.style.visibility = 'hidden'; else kept.push(r);
  }
}
function relabel() { document.querySelectorAll<HTMLElement>('.thana-label').forEach((e) => { e.textContent = pick(e.dataset.bn, e.dataset.en); }); declutter(); }

let riderMarker: maplibregl.Marker;
const pickupMarker = new maplibregl.Marker({ element: (() => { const e = el('div', 'mk mk-pickup'); e.append(icon(ICON.bag, 18)); return e; })() });
const dropMarker = new maplibregl.Marker({ element: (() => { const e = el('div', 'mk mk-drop'); e.append(icon(ICON.pin, 20)); return e; })(), anchor: 'bottom' });
let offerMarkers: maplibregl.Marker[] = [];

function onMapClick(ev: maplibregl.MapMouseEvent) {
  const hits = map.queryRenderedFeatures(ev.point, { layers: ['metro-stations', 'landmarks', 'fog'] });
  const station = hits.find((h: MapGeoJSONFeature) => h.layer.id === 'metro-stations');
  const lm = hits.find((h: MapGeoJSONFeature) => h.layer.id === 'landmarks');
  const ward = hits.find((h: MapGeoJSONFeature) => h.layer.id === 'fog');
  if (phase === 'choose' && ward) return chooseWard(String(ward.properties.id));
  if (station) return popup(ev.lngLat, pick(station.properties.bn, station.properties.en), `${t('metroStation')} · MRT-6${station.properties.status !== 'operating' ? ` · ${getLang() === 'bn' ? 'চালু হয়নি' : 'not open yet'}` : ''}`);
  if (lm) return popup(ev.lngLat, pick(lm.properties.bn, lm.properties.en), lm.properties.v === 1 ? t('verified') : t('unverified'));
  if (ward) return wardPopup(ev.lngLat, ward);
}
function popup(at: maplibregl.LngLatLike, title: string, sub: string) {
  const d = el('div', 'pop'); d.append(el('b', '', title), el('div', 'pop-sub', sub));
  new maplibregl.Popup({ closeButton: false, maxWidth: '260px' }).setLngLat(at).setDOMContent(d).addTo(map);
}
function wardPopup(at: maplibregl.LngLatLike, f: MapGeoJSONFeature) {
  const w = wards.get(String(f.properties.id));
  if (!w) return;
  const th = w.thanas.map((x) => thanaLabel(x.id)).join(', ');
  popup(at, wardLabel(w.id), `${t('thana')}: ${th}\n${t('pop')}: ${num((w.pop ?? 0).toLocaleString('en-IN'))}${S.unlocked.includes(w.id) ? '' : `\n${t('lockedHint')}`}`);
}

// ---------- onboarding ----------
let picked: string | null = null;
function chooseWard(id: string) {
  if (picked) map.setFeatureState({ source: 'wards', id: picked }, { pick: false });
  picked = id;
  map.setFeatureState({ source: 'wards', id }, { pick: true });
  renderSheet();
}
async function startAt(wardId: string) {
  if (picked) map.setFeatureState({ source: 'wards', id: picked }, { pick: false });
  S.homeWard = wardId;
  S.unlocked = [wardId];
  save(S);
  applyFog();
  const w = wards.get(wardId)!;
  riderNode = await router.nearest(w.c[0], w.c[1]);
  riderPos = w.c;
  placeRider();
  map.flyTo({ center: w.c, zoom: 14.5, duration: 900 });
  newShift(false);
}

// ---------- shift / offers ----------
function newShift(advanceDay = true) {
  if (advanceDay) { S.day++; save(S); }
  seed = (S.day * 7919 + 13) >>> 0;
  clockMin = SHIFT_START;
  shift = { deliveries: 0, onTime: 0, taka: 0, golis: 0 };
  closeModal();
  showOffers();
}
async function showOffers() {
  await waitPlaces();
  phase = 'offers';
  ride = null;
  src('route').setData(emptyFC()); src('route-next').setData(emptyFC());
  pickupMarker.remove(); dropMarker.remove();
  offers = gen.offers(new Set(S.unlocked), riderPos, clockMin, seed, ++orderCounter);
  offerMarkers.forEach((m) => m.remove());
  offerMarkers = offers.flatMap((o, i) => {
    const a = el('div', 'mk mk-offer', num(i + 1)); const b = el('div', 'mk mk-offer mk-offer-drop', num(i + 1));
    return [new maplibregl.Marker({ element: a }).setLngLat([o.pickup[0], o.pickup[1]]).addTo(map), new maplibregl.Marker({ element: b }).setLngLat([o.drop[0], o.drop[1]]).addTo(map)];
  });
  if (offers.length) {
    const b = new maplibregl.LngLatBounds(riderPos, riderPos);
    for (const o of offers) { b.extend([o.pickup[0], o.pickup[1]]); b.extend([o.drop[0], o.drop[1]]); }
    map.fitBounds(b, { padding: { top: 70, bottom: Math.min(380, innerHeight * 0.5), left: 30, right: 30 }, maxZoom: 15, duration: 700 });
  }
  hud(); renderSheet();
}

async function takeOffer(o: Offer) {
  offerMarkers.forEach((m) => m.remove()); offerMarkers = [];
  toast(t('routing'), 1500);
  const opts = { vehicle: S.vehicle, startMin: clockMin, seed };
  const [r1, r2] = await Promise.all([router.route(riderNode, o.pickup[6], opts), router.route(o.pickup[6], o.drop[6], opts)]);
  if (!r1 || !r2) { toast(t('noRoute')); return showOffers(); }
  const deadline = clockMin + ((r1.sec + r2.sec) * 1.35) / 60 + 4;
  startLeg({ offer: o, leg: 'toPickup', route: r1, next: r2, deadline });
}
function startLeg(p: { offer: Offer; leg: Ride['leg']; route: Route; next: Route | null; deadline: number }) {
  const cum = [0];
  for (let i = 1; i < p.route.coords.length; i++) cum.push(cum[i - 1] + dist(p.route.coords[i - 1], p.route.coords[i]));
  ride = { ...p, i: 0, frac: 0, stepDur: null, cum, warned: new Set() };
  phase = 'riding';
  follow = true;
  pickupMarker.setLngLat([p.offer.pickup[0], p.offer.pickup[1]]).addTo(map);
  dropMarker.setLngLat([p.offer.drop[0], p.offer.drop[1]]).addTo(map);
  if (p.leg === 'toDrop') pickupMarker.remove();
  src('route').setData(line(p.route.coords));
  src('route-next').setData(p.next ? line(p.next.coords) : emptyFC());
  if (p.route.steps.length === 0) arrive();
  checkJam();
  renderSheet();
}
const line = (c: [number, number][]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} }] });
function dist(a: [number, number], b: [number, number]) {
  const k = Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * 111320;
}

// ---------- riding loop ----------
let last = 0;
function frame(ts: number) {
  const dt = Math.min(0.1, (ts - last) / 1000 || 0);
  last = ts;
  if (phase === 'riding' && ride) advance(dt * TIME_SCALE);
  requestAnimationFrame(frame);
}
let hudTick = 0;
function advance(gameSec: number) {
  const r = ride!;
  while (gameSec > 0 && r.i < r.route.steps.length) {
    const st = r.route.steps[r.i];
    if (r.stepDur == null) r.stepDur = Math.max(0.5, travelSec({ id: st.edge, len: st.len, cls: st.cls, flags: st.flags }, clockMin, seed, S.vehicle));
    const left = r.stepDur * (1 - r.frac);
    const take = Math.min(gameSec, left);
    r.frac += take / r.stepDur;
    clockMin += take / 60;
    gameSec -= take;
    if (r.frac >= 0.9999) {
      stepDone(st);
      r.i++; r.frac = 0; r.stepDur = null;
      if (r.i < r.route.steps.length) { riderNode = st.to; if (checkJam()) break; }
    }
  }
  // Position along the polyline.
  const done = r.i >= r.route.steps.length;
  const d = done ? r.route.lenM : r.route.steps[r.i].startM + r.frac * r.route.steps[r.i].len;
  riderPos = pointAt(r, d);
  riderMarker.setLngLat(riderPos);
  if (follow) map.jumpTo({ center: riderPos });
  if (++hudTick % 10 === 0) { hud(); updateSheetLive(); }
  if (done) { riderNode = r.route.nodes[r.route.nodes.length - 1]; arrive(); }
}
function pointAt(r: Ride, d: number): [number, number] {
  const c = r.route.coords, cum = r.cum;
  // cum is in metres along coords; route lengths come from the graph (geodesic). Scale to match.
  const target = (d / Math.max(1, r.route.lenM)) * cum[cum.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] <= target) lo = m; else hi = m; }
  const seg = cum[hi] - cum[lo] || 1, f = Math.min(1, Math.max(0, (target - cum[lo]) / seg));
  return [c[lo][0] + (c[hi][0] - c[lo][0]) * f, c[lo][1] + (c[hi][1] - c[lo][1]) * f];
}
function stepDone(st: Route['steps'][number]) {
  if (st.cls === CLS.GOLI && !S.golis[st.way]) {
    const r = ride!;
    const next = r.route.steps[r.i + 1];
    const coords = r.route.coords.slice(st.ci, (next ? next.ci : r.route.coords.length - 1) + 1).map(([x, y]) => [+x.toFixed(5), +y.toFixed(5)] as [number, number]);
    S.golis[st.way] = coords;
    S.taka += 3; shift.taka += 3; shift.golis++;
    src('golis').setData(golisFC());
    toast(`${t('newGoli')} ${pick(st.nameBn, st.nameEn) || t('unnamed')} +${taka(3)}`);
    save(S);
  }
}

/** Look ahead ~900 m for a jam event on the route; if found, pause and offer a goli detour. */
function checkJam(): boolean {
  const r = ride!;
  let ahead = 0;
  for (let j = r.i; j < r.route.steps.length && ahead < 900; j++) {
    const st = r.route.steps[j];
    ahead += st.len;
    if (r.warned.has(st.edge) || st.cls > CLS.MAIN) continue;
    if (jamEvent(st.edge, st.cls, clockMin, seed) > 0) {
      const jamEdges = r.route.steps.slice(j, j + 8).filter((s) => s.cls <= CLS.MAIN && jamEvent(s.edge, s.cls, clockMin, seed) > 0).map((s) => s.edge);
      jamEdges.forEach((e) => r.warned.add(e));
      void offerDetour(jamEdges, st);
      return true;
    }
  }
  return false;
}
async function offerDetour(jamEdges: number[], st: Route['steps'][number]) {
  const r = ride!;
  phase = 'jam';
  const from = r.route.steps[r.i].from;
  const dest = r.route.nodes[r.route.nodes.length - 1];
  const stayRest = r.route.steps.slice(r.i).reduce((a, s) => a + travelSec({ id: s.edge, len: s.len, cls: s.cls, flags: s.flags }, clockMin, seed, S.vehicle), 0);
  const alt = await router.route(from, dest, { vehicle: S.vehicle, startMin: clockMin, seed, avoid: jamEdges, goliBias: 1.6 });
  const road = pick(st.nameBn, st.nameEn) || (getLang() === 'bn' ? 'বড় রাস্তা' : 'the main road');
  modal((card) => {
    card.append(el('h2', '', t('jamAhead')), el('p', '', road));
    const row = el('div', 'choice-row');
    const stay = button(`${t('viaJam')}\n${mins(stayRest)}`, () => { closeModal(); phase = 'riding'; renderSheet(); }, 'btn btn-ghost');
    row.append(stay);
    if (alt && alt.steps.length) {
      const go = button(`${t('jamGoli')}\n${mins(alt.sec)}`, () => {
        closeModal();
        startLeg({ offer: r.offer, leg: r.leg, route: alt, next: r.next, deadline: r.deadline });
        ride!.warned = new Set([...r.warned]);
      }, 'btn btn-hot');
      row.append(go);
    } else card.append(el('p', 'muted', t('noDetour')));
    card.append(row);
  });
}

async function arrive() {
  const r = ride!;
  if (r.leg === 'toPickup') {
    toast(t('pickedUp'));
    visitLandmark(r.offer.pickup);
    startLeg({ offer: r.offer, leg: 'toDrop', route: r.next!, next: null, deadline: r.deadline });
    // The pickup→drop route was timed at order time; re-route now so traffic is current.
    const fresh = await router.route(riderNode, r.offer.drop[6], { vehicle: S.vehicle, startMin: clockMin, seed });
    if (fresh && ride && ride.leg === 'toDrop' && ride.i === 0 && ride.frac < 0.2) startLeg({ offer: r.offer, leg: 'toDrop', route: fresh, next: null, deadline: r.deadline });
    return;
  }
  phase = 'offers';
  const late = clockMin > r.deadline;
  const early = r.deadline - clockMin;
  const tip = !late && early > 5 ? Math.round(r.offer.pay * 0.15 / 5) * 5 : 0;
  const pay = (late ? Math.round(r.offer.pay * 0.5) : r.offer.pay) + tip;
  S.taka += pay; S.deliveries++;
  S.rep = Math.max(0, Math.min(5, S.rep + (late ? -0.4 : 0.15)));
  shift.deliveries++; shift.taka += pay; if (!late) shift.onTime++;
  visitLandmark(r.offer.drop);
  const dropWard = r.offer.drop[3];
  let unlockedNow = '';
  if (!S.unlocked.includes(dropWard)) { S.unlocked.push(dropWard); unlockedNow = dropWard; applyFog(); }
  save(S);
  src('route').setData(emptyFC()); src('route-next').setData(emptyFC());
  dropMarker.remove();
  modal((card) => {
    card.append(el('h2', '', `${t('delivered')} · ${late ? t('late') : t('onTime')}`));
    card.append(el('p', 'big', `+${taka(pay)}${tip ? ` (${t('tip')} ${taka(tip)})` : ''}`));
    if (unlockedNow) card.append(el('p', 'unlock', `${t('unlocked')} ${wardLabel(unlockedNow)} (${thanaLabel(wards.get(unlockedNow)?.mainThana ?? null)})`));
    card.append(button(clockMin >= SHIFT_START + SHIFT_LEN ? t('shiftOver') : t('newOrders'), () => { closeModal(); if (clockMin >= SHIFT_START + SHIFT_LEN) endShift(); else showOffers(); }, 'btn btn-hot'));
  });
  hud();
}
function visitLandmark(p: Place) {
  if (p[2] !== 'landmark') return;
  const n = placeName(p);
  if (!S.landmarks.includes(n)) S.landmarks.push(n);
}

async function endShift() {
  phase = 'summary';
  const r: ShiftResult = { day: S.day, seed, deliveries: shift.deliveries, onTime: shift.onTime, taka: shift.taka, golisFound: shift.golis, homeWard: S.homeWard, homeThana: wards.get(S.homeWard ?? '')?.mainThana ?? null, finishedAt: new Date().toISOString() };
  await scores.submit(r);
  const card = `গলি #${r.day}\n${'🛵'.repeat(r.deliveries) || '—'}\n${'✅'.repeat(r.onTime)}${'⏰'.repeat(r.deliveries - r.onTime)}\n🧭 ${r.golisFound} · ৳${r.taka}`;
  modal((c) => {
    c.append(el('h2', '', t('shiftOver')));
    c.append(el('p', 'big', `${num(r.deliveries)} ${t('deliveries')} · ${taka(r.taka)} ${t('earned')}`));
    c.append(el('pre', 'share', card));
    c.append(button(t('newShift'), () => newShift(true), 'btn btn-hot'));
  });
}

// ---------- bottom sheet ----------
function renderSheet() {
  const sh = $('sheet');
  sh.replaceChildren();
  if (phase === 'choose') {
    sh.append(el('h1', '', t('findPara')), el('p', 'muted', t('findParaHint')));
    if (picked) {
      const w = wards.get(picked)!;
      sh.append(el('p', 'picked', `${wardLabel(picked)} — ${w.thanas.map((x) => thanaLabel(x.id)).join(', ')}`));
      const row = el('div', 'choice-row');
      row.append(button(t('startHere'), () => startAt(picked!), 'btn btn-hot'));
      sh.append(row);
    }
    sh.append(button(t('pilotStart'), () => startAt(PILOT_WARD), picked ? 'btn btn-ghost' : 'btn btn-hot'));
    return;
  }
  if (phase === 'offers') {
    sh.append(el('h2', '', `${t('newOrders')} · ${t('pickOne')}`));
    const list = el('div', 'offers');
    offers.forEach((o, i) => {
      const b = el('button', 'offer') as HTMLButtonElement;
      b.type = 'button';
      const head = el('div', 'offer-head');
      head.append(el('span', 'offer-n', num(i + 1)), el('span', 'offer-pay', taka(o.pay)), el('span', 'offer-km', km(o.distM)));
      if (o.newArea) head.append(el('span', 'badge', t('newArea')));
      b.append(head, el('div', 'offer-from', placeLine(o.pickup)), el('div', 'offer-to', `→ ${placeLine(o.drop)}`));
      b.onclick = () => takeOffer(o);
      list.append(b);
    });
    if (!offers.length) list.append(el('p', 'muted', t('noRoute')));
    sh.append(list);
    return;
  }
  if ((phase === 'riding' || phase === 'jam') && ride) {
    const o = ride.offer;
    sh.append(el('h2', '', ride.leg === 'toPickup' ? t('toPickup') : t('toDrop')));
    sh.append(el('div', 'offer-from', placeLine(o.pickup)), el('div', 'offer-to', `→ ${placeLine(o.drop)}`));
    const live = el('div', 'live'); live.id = 'live'; sh.append(live);
    if (!follow) sh.append(button(t('follow'), () => { follow = true; renderSheet(); }, 'btn btn-ghost'));
    updateSheetLive();
  }
}
function updateSheetLive() {
  const live = document.getElementById('live');
  if (!live || !ride) return;
  const left = ride.deadline - clockMin;
  const st = ride.route.steps[Math.min(ride.i, ride.route.steps.length - 1)];
  live.textContent = `${t('deadline')}: ${left >= 0 ? mins(left * 60) : t('late')} · ${pick(st?.nameBn, st?.nameEn) || t('unnamed')}`;
  live.classList.toggle('late', left < 0);
}

function placeRider() {
  if (!riderMarker) {
    const e = el('div', 'rider'); e.append(icon(ICON.bike, 22));
    riderMarker = new maplibregl.Marker({ element: e });
  }
  riderMarker.setLngLat(riderPos).addTo(map);
}

// ---------- menu ----------
function openJournal() {
  modal((c) => {
    c.append(el('h2', '', t('journal')));
    const dl = el('dl', 'stats');
    const row = (k: string, v: string) => { dl.append(el('dt', '', k), el('dd', '', v)); };
    row(t('wardsOpen'), `${num(S.unlocked.length)} / ${num(wards.size)}`);
    row(t('golisFound'), num(Object.keys(S.golis).length));
    row(t('landmarksSeen'), num(S.landmarks.length));
    row(t('deliveries'), num(S.deliveries));
    row(t('rep'), `${num(S.rep.toFixed(1))} / ${num(5)}`);
    c.append(dl);
    if (S.landmarks.length) c.append(el('p', 'muted', S.landmarks.slice(-8).join(' · ')));
    c.append(el('h3', '', t('about')), el('p', 'small', t('credits')), el('p', 'small', t('dataGaps')));
    const links = el('p', 'small');
    const a = el('a', '', 'openstreetmap.org/copyright') as HTMLAnchorElement; a.href = 'https://www.openstreetmap.org/copyright'; a.target = '_blank'; a.rel = 'noopener';
    links.append(a); c.append(links);
    const row2 = el('div', 'choice-row');
    row2.append(button(t('close'), closeModal, 'btn btn-hot'), button(t('reset'), () => { reset(); S = newState(); location.reload(); }, 'btn btn-ghost'));
    c.append(row2);
  });
}

// ---------- boot ----------
async function boot() {
  $('boot-msg').textContent = t('loading');
  const [wl, th] = await Promise.all([
    fetch(`${BASE}wards.json`).then((r) => r.json()),
    fetch(`${BASE}thanas.json`).then((r) => r.json()),
  ]);
  wards = new Map((wl as WardInfo[]).map((w) => [w.id, w]));
  thanaNames = new Map(th.map((x: any) => [x.id, { bn: x.bn, en: x.en }]));
  router = new RouterClient(BASE);
  // Places (≈0.5 MB gz) are only needed once riding starts: load them after the map is up.
  await Promise.all([initMap(), router.init()]);
  const placesReady = fetch(`${BASE}places.json`).then((r) => r.json()).then((pl: Place[]) => {
    places = pl;
    gen = new OrderGen(places, wards);
    if (map?.getSource('landmarks')) src('landmarks').setData(landmarksFC());
  });
  waitPlaces = () => placesReady;
  for (const x of th) x.pop = [...wards.values()].reduce((a, w) => a + (w.thanas.find((y) => y.id === x.id)?.pop ?? 0), 0);
  thanaMarkers(th);
  $('hud').hidden = false;
  $('boot').hidden = true;
  $('btn-lang').onclick = () => { setLang(getLang() === 'bn' ? 'en' : 'bn'); S.lang = getLang(); save(S); relabel(); hud(); renderSheet(); };
  $('btn-menu').onclick = openJournal;
  map.once('idle', () => applyFog());
  applyFog();
  if (S.homeWard && wards.has(S.homeWard)) {
    const w = wards.get(S.homeWard)!;
    riderPos = w.c;
    riderNode = await router.nearest(w.c[0], w.c[1]);
    placeRider();
    map.jumpTo({ center: w.c, zoom: 14.5 });
    newShift(false);
  } else {
    phase = 'choose';
    hud(); renderSheet();
  }
  (window as any).__goli = { tileStats, routerMode: () => router.mode, phase: () => phase };
  requestAnimationFrame(frame);
}

boot().catch((e) => {
  console.error(e);
  $('boot-msg').textContent = `Error: ${(e as Error).message}`;
});
